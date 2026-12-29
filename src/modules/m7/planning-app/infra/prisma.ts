import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { ConsumptionPosting, ExportBatch, ReconIssue } from "../../consumption";
import { MapCatalog, type Item as M7Item, type ItemCatalog } from "../../item-master";
import type { MrpResult, OpenTransfer, RequirementSnapshot } from "../../mrp";
import type { Completion, ProdLine } from "../../production-order";
import { dec } from "../../shared/decimal";
import type { Manufacturer, SupplyRuleSet } from "../../supply-rule";
import { kstDate } from "../../shared/time";
import { composeStock, matchesLegacyStock, ownStockAsOf, type BuildExport, type PlanningStore, type StockImportWriteOptions, type StockSnapshot, type WarehouseAsOf } from "..";

export const INITIAL_EMPTY_STOCK = "M7-INITIAL-EMPTY-STOCK-SNAPSHOT";

function toDateOnlyUtc(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

function fromDateOnlyUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function mapProdLine(l: {
  id: string;
  orderId: string;
  lineNo: number;
  finishedItemId: string;
  orderQty: number;
  dueDate: Date;
  status: string;
  confirmedAt: Date | null;
  confirmedBy: string | null;
  completedQty: number;
  order: { manufacturerId: string };
}): ProdLine {
  return {
    id: l.id,
    orderId: l.orderId,
    manufacturerId: l.order.manufacturerId,
    lineNo: l.lineNo,
    finishedItemCode: l.finishedItemId,
    orderQty: l.orderQty,
    dueDate: fromDateOnlyUtc(l.dueDate),
    status: l.status as ProdLine["status"],
    confirmedAt: l.confirmedAt,
    confirmedBy: l.confirmedBy,
    completedQty: l.completedQty,
  };
}

function mapPosting(p: Prisma.ConsumptionPostingGetPayload<object> & { exportBatch?: { createdAt: Date } | null }): ConsumptionPosting {
  return {
    id: p.id, completionId: p.completionId, requirementLineId: p.requirementLineId,
    materialItemCode: p.materialItemId, warehouseCode: p.warehouseCode, qty: dec(String(p.qtyStockUnit)),
    unit: p.unit, postingDate: fromDateOnlyUtc(p.postedOn), status: p.status, exportBatchId: p.exportBatchId,
    exportedAt: p.exportBatch?.createdAt ?? null,
  };
}

/** 저장된 창고별 기준일을 읽습니다. 빈 초기 자료는 재고를 올린 적이 없는 것으로 봅니다. */
export function mapWarehouseAsOf(s: { fileSha256: string; warehouseAsOf: Prisma.JsonValue }): WarehouseAsOf | undefined {
  if (s.fileSha256 === INITIAL_EMPTY_STOCK) return {};
  if (!s.warehouseAsOf) return undefined;
  const stored = s.warehouseAsOf as Record<string, { asOf: string; importId: string; uploadedAt?: string }>;
  return Object.fromEntries(Object.entries(stored).map(([wh, v]) => [wh, {
    asOf: new Date(v.asOf), importId: v.importId, uploadedAt: v.uploadedAt ? new Date(v.uploadedAt) : undefined,
  }]));
}

function mapStock(s: Prisma.StockSnapshotImportGetPayload<{ include: { rows: true } }>): StockSnapshot {
  return {
    id: s.id,
    fileSha256: s.fileSha256,
    takenAt: s.asOf,
    warehouseAsOf: mapWarehouseAsOf(s),
    rows: s.rows.map((row) => ({
      warehouseCode: row.warehouseCode,
      itemCode: row.itemCode,
      qty: dec(String(row.qty)),
      usable: row.usable,
      holdReason: row.holdReason,
    })),
  };
}

export async function readLatestStock(db: Prisma.TransactionClient) {
  const realSnapshot = await db.stockSnapshotImport.findFirst({
    where: { fileSha256: { not: INITIAL_EMPTY_STOCK } },
    include: { rows: true },
    orderBy: [{ asOf: "desc" }, { id: "desc" }],
  });
  if (realSnapshot) return mapStock(realSnapshot);

  const fallback = await db.stockSnapshotImport.findFirst({
    include: { rows: true },
    orderBy: [{ asOf: "desc" }, { id: "desc" }],
  });
  return fallback ? mapStock(fallback) : null;
}

/** 그 창고를 직접 올린 재고 자료와 창고 기준일. 이어받은 자료는 뺍니다. */
async function ownStockImports(warehouseCode: string, from?: Date) {
  const imports = await prisma.stockSnapshotImport.findMany({
    where: { ...(from ? { asOf: { gte: from } } : {}), rows: { some: { warehouseCode } } },
    orderBy: [{ asOf: "desc" }, { id: "desc" }],
    select: { id: true, fileSha256: true, asOf: true, warehouseAsOf: true, _count: { select: { rows: { where: { warehouseCode } } } } },
  });
  return imports.flatMap((s) => {
    const asOf = ownStockAsOf({ id: s.id, fileSha256: s.fileSha256, takenAt: s.asOf, rows: [], warehouseAsOf: mapWarehouseAsOf(s) }, warehouseCode);
    return asOf ? [{ id: s.id, asOf, rowCount: s._count.rows }] : [];
  });
}

/** 월말 대조에 쓸 재고가 있는 달(최근 달부터). 달마다 findStockTakenBetween이 고르는 자료를 알려 줍니다. */
export async function listStockMonths(warehouseCode: string) {
  const months = new Map<string, { yearMonth: string; asOf: string; rowCount: number }>();
  for (const s of await ownStockImports(warehouseCode)) {
    const asOf = kstDate(s.asOf);
    const yearMonth = asOf.slice(0, 7);
    const current = months.get(yearMonth);
    if (!current || asOf > current.asOf) months.set(yearMonth, { yearMonth, asOf, rowCount: s.rowCount });
  }
  return [...months.values()].sort((a, b) => b.yearMonth.localeCompare(a.yearMonth));
}

/**
 * 기간 안의 날짜로 그 창고를 직접 올린 가장 새로운 재고 자료. 다른 창고를 올릴 때 이어받은 수량은 쓰지 않습니다(ADR-004).
 */
export async function findStockTakenBetween(warehouseCode: string, from: Date, to: Date) {
  // 이른 날짜의 파일을 나중에 올리면 자료의 asOf가 창고 기준일보다 뒤일 수 있어 상한은 창고 기준일로만 봅니다.
  const own = await ownStockImports(warehouseCode, from);
  let best: { id: string; asOf: Date } | null = null;
  for (const s of own) {
    if (s.asOf >= from && s.asOf <= to && (!best || kstDate(s.asOf) > kstDate(best.asOf))) best = s;
  }
  return best && prisma.stockSnapshotImport.findUnique({ where: { id: best.id }, include: { rows: { where: { warehouseCode } } } });
}

export class PrismaPlanningStore implements PlanningStore {
  constructor(private readonly tx?: Prisma.TransactionClient) {}

  private get reader() { return this.tx ?? prisma; }

  private atomic<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.tx ? operation(this.tx) : prisma.$transaction(operation);
  }

  async getLine(id: string): Promise<ProdLine | null> {
    const row = await this.reader.productionOrderLine.findUnique({
      where: { id },
      include: { order: { select: { manufacturerId: true } } },
    });
    return row ? mapProdLine(row) : null;
  }

  async listLines(): Promise<ProdLine[]> {
    const rows = await this.reader.productionOrderLine.findMany({
      include: { order: { select: { manufacturerId: true } } },
      orderBy: [{ dueDate: "asc" }, { lineNo: "asc" }],
    });
    return rows.map(mapProdLine);
  }

  async saveLine(line: ProdLine): Promise<void> {
    await prisma.productionOrderLine.upsert({
      where: { id: line.id },
      update: {
        status: line.status,
        confirmedAt: line.confirmedAt,
        confirmedBy: line.confirmedBy,
        completedQty: line.completedQty,
        orderQty: line.orderQty,
        dueDate: toDateOnlyUtc(line.dueDate),
      },
      create: {
        id: line.id,
        orderId: line.orderId,
        lineNo: line.lineNo,
        finishedItemId: line.finishedItemCode,
        orderQty: line.orderQty,
        dueDate: toDateOnlyUtc(line.dueDate),
        status: line.status,
        confirmedAt: line.confirmedAt,
        confirmedBy: line.confirmedBy,
        completedQty: line.completedQty,
      },
    });
  }

  async activeSnapshot(lineId: string): Promise<RequirementSnapshot | null> {
    const row = await this.reader.requirementSnapshot.findFirst({
      where: { poLineId: lineId, status: "ACTIVE" },
      include: { lines: { orderBy: { bomLineNo: "asc" } } },
    });
    if (!row) return null;
    return {
      id: row.id,
      poLineId: row.poLineId,
      bomVersionId: row.bomVersionId,
      supplyRuleSetId: row.supplyRuleSetId,
      orderQty: row.orderQty,
      baseQty: row.baseQty,
      calcVersion: row.calcVersion,
      status: row.status,
      fixedAt: row.fixedAt,
      fixedBy: row.fixedBy,
      reason: row.reason,
      warnings: Array.isArray(row.warnings)
        ? (row.warnings as RequirementSnapshot["warnings"])
        : [],
      lines: row.lines.map((l) => ({
        id: l.id,
        bomLineNo: l.bomLineNo,
        materialItemCode: l.materialItemId,
        stage: l.stage,
        procurementType: l.procurementType,
        baseQty: row.baseQty,
        bomUnit: l.bomUnit,
        qtyPerBase: dec(String(l.qtyPerBase)),
        lossRatePct: dec(String(l.lossRatePct)),
        containerRule: l.containerRule,
        innerPerCarton: l.innerPerCarton != null ? dec(l.innerPerCarton) : null,
        stockUnit: l.stockUnit,
        conversionFactor: dec(String(l.conversionFactor)),
        grossStockQty: dec(String(l.grossStockQty)),
        tracked: l.tracked,
      })),
    };
  }

  async saveSnapshot(s: RequirementSnapshot, line: ProdLine): Promise<void> {
    await this.atomic(async (tx) => {
      await tx.requirementSnapshot.updateMany({
        where: { poLineId: s.poLineId, status: "ACTIVE" },
        data: { status: "SUPERSEDED" },
      });

      await tx.requirementSnapshot.create({
        data: {
          id: s.id,
          poLineId: s.poLineId,
          bomVersionId: s.bomVersionId,
          supplyRuleSetId: s.supplyRuleSetId,
          orderQty: s.orderQty,
          baseQty: s.baseQty,
          calcVersion: s.calcVersion,
          status: s.status,
          fixedAt: s.fixedAt,
          fixedBy: s.fixedBy,
          reason: s.reason,
          warnings: s.warnings as unknown as Prisma.InputJsonValue,
          lines: {
            create: s.lines.map((l) => ({
              id: l.id,
              bomLineNo: l.bomLineNo,
              materialItemId: l.materialItemCode,
              stage: l.stage,
              procurementType: l.procurementType,
              bomUnit: l.bomUnit,
              qtyPerBase: l.qtyPerBase.toString(),
              lossRatePct: l.lossRatePct.toString(),
              containerRule: l.containerRule,
              innerPerCarton:
                l.innerPerCarton != null ? Number(l.innerPerCarton.toFixed(0)) : null,
              stockUnit: l.stockUnit,
              conversionFactor: l.conversionFactor.toString(),
              grossStockQty: l.grossStockQty.toString(),
              tracked: l.tracked,
            })),
          },
        },
      });

      await tx.productionOrderLine.update({
        where: { id: line.id },
        data: {
          status: line.status,
          confirmedAt: line.confirmedAt,
          confirmedBy: line.confirmedBy,
          completedQty: line.completedQty,
        },
      });
    });
  }

  async completions(lineId: string): Promise<Completion[]> {
    const rows = await this.reader.productionCompletion.findMany({
      where: { poLineId: lineId },
      orderBy: { seq: "asc" },
    });
    return rows.map((r) => ({
      id: r.id,
      poLineId: r.poLineId,
      seq: r.seq,
      qty: r.qty,
      cumulativeQty: r.cumulativeQty,
      completedOn: fromDateOnlyUtc(r.completedOn),
      lotNo: r.lotNo,
      sourceKey: r.sourceKey,
      reversalOfId: r.reversalOfId,
      enteredBy: r.enteredBy,
    }));
  }

  async saveCompletion(
    c: Completion,
    postings: ConsumptionPosting[],
    issues: ReconIssue[],
    line: ProdLine
  ): Promise<void> {
    await this.atomic(async (tx) => {
      // P2-8: 완료 기록 저장 시 같은 트랜잭션 안에서 LOT를 연결(append-only 준수)
      let lotId: string | null = null;
      if (c.lotNo?.trim()) {
        const mfr = await tx.manufacturer.findUnique({
          where: { id: line.manufacturerId },
          select: { code: true },
        });
        if (mfr) {
          const rawLotNo = c.lotNo.trim();
          const normalizedLotNo = rawLotNo.replace(/\s+/g, " ").toUpperCase();
          const existingSameScope = await tx.lot.findMany({
            where: { manufacturerCode: mfr.code, itemCode: line.finishedItemCode },
            select: { normalizedLotNo: true },
          });
          const stripZeros = (s: string) => s.replace(/(^|[^0-9])0+(?=[0-9])/g, "$1");
          const conflict = existingSameScope.some(
            (x) => x.normalizedLotNo !== normalizedLotNo && stripZeros(x.normalizedLotNo) === stripZeros(normalizedLotNo)
          );
          const lot = await tx.lot.upsert({
            where: {
              manufacturerCode_itemCode_normalizedLotNo: {
                manufacturerCode: mfr.code,
                itemCode: line.finishedItemCode,
                normalizedLotNo,
              },
            },
            update: conflict ? { leadingZeroWarning: true } : {},
            create: {
              manufacturerCode: mfr.code,
              itemCode: line.finishedItemCode,
              rawLotNo,
              normalizedLotNo,
              leadingZeroWarning: conflict,
              createdBy: c.enteredBy,
            },
          });
          lotId = lot.id;
        }
      }

      await tx.productionCompletion.create({
        data: {
          id: c.id,
          poLineId: c.poLineId,
          seq: c.seq,
          qty: c.qty,
          cumulativeQty: c.cumulativeQty,
          completedOn: toDateOnlyUtc(c.completedOn),
          lotNo: c.lotNo,
          lotId,
          sourceKey: c.sourceKey,
          reversalOfId: c.reversalOfId,
          enteredBy: c.enteredBy,
        },
      });

      if (postings.length > 0) {
        await tx.consumptionPosting.createMany({
          data: postings.map((p) => ({
            id: p.id,
            completionId: p.completionId,
            requirementLineId: p.requirementLineId,
            materialItemId: p.materialItemCode,
            manufacturerId: line.manufacturerId,
            warehouseCode: p.warehouseCode,
            qtyStockUnit: p.qty.toString(),
            unit: p.unit,
            postedOn: toDateOnlyUtc(p.postingDate),
            status: p.status,
            exportBatchId: p.exportBatchId,
          })),
        });
      }

      if (issues.length > 0) {
        await tx.reconciliationIssue.createMany({
          data: issues.map((i) => ({
            kind:
              i.kind === "NEGATIVE_PROJECTED" ||
              i.kind === "ECOUNT_MISMATCH" ||
              i.kind === "MONTHLY_RETURN_DIFF"
                ? i.kind
                : "ECOUNT_MISMATCH",
            materialItemId: i.materialItemCode ?? "",
            manufacturerId: line.manufacturerId,
            warehouseCode: i.warehouseCode,
            expectedQty: i.expected ? i.expected.toString() : null,
            actualQty: i.actual ? i.actual.toString() : null,
            diffQty: i.diff ? i.diff.toString() : null,
            refType: "COMPLETION",
            refId: c.id,
            status: i.status === "OPEN" ? "OPEN" : "RESOLVED",
            resolution: i.cause ?? null,
            resolvedBy: i.closedBy ?? null,
            resolvedAt: i.closedAt ?? null,
            openedAt: i.openedAt,
          })),
        });
      }

      await tx.productionOrderLine.update({
        where: { id: line.id },
        data: {
          status: line.status,
          completedQty: line.completedQty,
        },
      });
    });
  }

  async postings(): Promise<ConsumptionPosting[]> {
    const rows = await this.reader.consumptionPosting.findMany({
      orderBy: [{ postedOn: "asc" }, { id: "asc" }],
      include: { exportBatch: { select: { createdAt: true } } },
    });
    return rows.map(mapPosting);
  }

  async createExport(build: BuildExport): Promise<ExportBatch | null> {
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(7, 1)::text`;
      // Resume claims left by older versions before taking new postings.
      const interrupted = await tx.ecountExportBatch.findFirst({
        where: { fileSha256: { startsWith: "pending:" }, uploadedConfirmedAt: null },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      const rows = await tx.consumptionPosting.findMany({
        where: interrupted
          ? { exportBatchId: interrupted.id, status: "EXPORTED" }
          : { status: "PENDING_EXPORT", exportBatchId: null },
        orderBy: [{ postedOn: "asc" }, { id: "asc" }],
      });
      if (rows.length === 0) {
        if (interrupted) await tx.ecountExportBatch.delete({ where: { id: interrupted.id } });
        return null;
      }

      const batch = await build(rows.map((row) => ({
        ...mapPosting(row), status: "PENDING_EXPORT", exportBatchId: null,
      })), interrupted?.id, interrupted?.createdBy, interrupted?.createdAt);
      if (!batch) return null;

      const file = { fileSha256: batch.fileSha256, rowCount: batch.rowCount, fileBytes: new Uint8Array(batch.file) };
      if (interrupted) {
        await tx.ecountExportBatch.update({ where: { id: interrupted.id }, data: file });
      } else {
        await tx.ecountExportBatch.create({
          data: { ...file, id: batch.id, blobKey: `exports/${batch.id}.xlsx`, createdBy: batch.createdBy, createdAt: batch.createdAt },
        });
        await tx.consumptionPosting.updateMany({
          where: { id: { in: batch.postingIds } },
          data: { status: "EXPORTED", exportBatchId: batch.id },
        });
      }
      return batch;
    }, { timeout: 30_000 });
  }

  async getExport(id: string): Promise<ExportBatch | null> {
    const b = await prisma.ecountExportBatch.findUnique({
      where: { id },
      include: { postings: { select: { id: true } } },
    });
    if (!b) return null;
    return {
      id: b.id,
      fileSha256: b.fileSha256,
      postingIds: b.postings.map((p) => p.id),
      rowCount: b.rowCount,
      createdBy: b.createdBy,
      createdAt: b.createdAt,
      confirmedAt: b.uploadedConfirmedAt,
      confirmedBy: b.uploadedConfirmedBy,
      file: b.fileBytes ?? new Uint8Array(),
    };
  }

  async confirmExport(id: string, by: string, at: Date): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.ecountExportBatch.update({
        where: { id },
        data: { uploadedConfirmedAt: at, uploadedConfirmedBy: by },
      });
      await tx.consumptionPosting.updateMany({
        where: { exportBatchId: id },
        data: { status: "CONFIRMED_IN_ECOUNT" },
      });
    });
  }

  async latestStock(): Promise<StockSnapshot | null> {
    return readLatestStock(this.reader);
  }

  async importStock(input: StockSnapshot, options: StockImportWriteOptions) {
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(7, 2)::text`;
      const existing = await tx.stockSnapshotImport.findUnique({
        where: { fileSha256: input.fileSha256 }, include: { rows: true },
      });
      if (existing) return { duplicate: true, snapshot: mapStock(existing), carriedRows: 0 };

      const warehouses = options.replaceWarehouses;
      if (warehouses && options.legacyFileSha256) {
        const legacy = await tx.stockSnapshotImport.findUnique({
          where: { fileSha256: options.legacyFileSha256 }, include: { rows: true },
        });
        if (legacy && matchesLegacyStock(mapStock(legacy), input, warehouses)) {
          return { duplicate: true, snapshot: mapStock(legacy), carriedRows: 0 };
        }
      }

      const previous = await readLatestStock(tx);
      // When an explicit snapshot date (기준일) is parsed from the ECOUNT file, preserve it for monthly reconciliation.
      // Otherwise keep monotonically increasing timestamps for concurrent uploads.
      const takenAt = options.takenAt ?? new Date(Math.max(Date.now(), (previous?.takenAt.getTime() ?? 0) + 1));
      const { current, history, carriedRows, olderWarehouses } = composeStock(previous, { ...input, takenAt }, warehouses, !!options.takenAt);
      if (history) {
        // 같은 날짜의 과거 자료를 다시 올리면 나중 것이 월말 대조에 쓰이도록 1ms씩 뒤에 둡니다.
        const sameDay = await tx.stockSnapshotImport.aggregate({
          _max: { asOf: true },
          where: { asOf: { gte: history.takenAt, lt: new Date(history.takenAt.getTime() + 1000) } },
        });
        if (sameDay._max.asOf) history.takenAt = new Date(sameDay._max.asOf.getTime() + 1);
      }
      for (const snapshot of [history, current]) if (snapshot) await tx.stockSnapshotImport.create({
        data: {
          id: snapshot.id, fileSha256: snapshot.fileSha256, asOf: snapshot.takenAt, importedBy: options.importedBy ?? "SYSTEM",
          warehouseAsOf: snapshot.warehouseAsOf as unknown as Prisma.InputJsonValue | undefined,
          rows: {
            create: snapshot.rows.map((row) => ({
              warehouseCode: row.warehouseCode,
              itemCode: row.itemCode,
              qty: row.qty.toString(),
              usable: row.usable ?? true,
              holdReason: row.holdReason ?? null,
            })),
          },
        },
      });
      return { duplicate: false, snapshot: (current ?? history)!, carriedRows, olderWarehouses };
    }, { timeout: 30_000 });
  }

  async issues(): Promise<ReconIssue[]> {
    const rows = await prisma.reconciliationIssue.findMany({
      orderBy: { openedAt: "desc" },
    });
    return rows.map((i) => ({
      kind:
        i.kind === "NEGATIVE_PROJECTED" ||
        i.kind === "ECOUNT_MISMATCH" ||
        i.kind === "MONTHLY_RETURN_DIFF"
          ? i.kind
          : "ECOUNT_MISMATCH",
      warehouseCode: i.warehouseCode,
      materialItemCode: i.materialItemId || null,
      expected: i.expectedQty ? dec(String(i.expectedQty)) : null,
      actual: i.actualQty ? dec(String(i.actualQty)) : null,
      diff: i.diffQty ? dec(String(i.diffQty)) : null,
      openedAt: i.openedAt,
      status: i.status === "OPEN" ? "OPEN" : "CLOSED",
      cause: i.resolution,
      closedBy: i.resolvedBy,
      closedAt: i.resolvedAt,
    }));
  }

  async openTransfers(): Promise<OpenTransfer[]> {
    const rows = await this.reader.warehouseTransfer.findMany({
      where: { status: { in: ["PLANNED", "EXPORTED"] } },
      orderBy: [{ transferDate: "asc" }, { id: "asc" }],
    });
    return rows.map((t) => ({
      materialItemCode: t.materialItemCode,
      fromWarehouseCode: t.fromWarehouseCode,
      toWarehouseCode: t.toWarehouseCode,
      manufacturerId: t.manufacturerId,
      qty: dec(String(t.qty)),
      expectedDate: fromDateOnlyUtc(t.transferDate),
      status: t.status as OpenTransfer["status"],
    }));
  }

  async saveMrpRun(r: MrpResult & { id: string; ranAt: Date; ranBy: string; asOfStockId: string }): Promise<void> {
    await this.reader.mrpRun.create({
      data: {
        id: r.id,
        runAt: r.ranAt,
        asOfStockId: r.asOfStockId,
        inputHash: r.inputHash,
        resultHash: r.resultHash,
        draftReference: r.draftReference as unknown as Prisma.InputJsonValue,
        info: r.info as unknown as Prisma.InputJsonValue,
        runBy: r.ranBy,
        lines: {
          create: r.lines.map((l) => ({
            materialItemId: l.materialItemCode,
            manufacturerId: l.manufacturerId,
            grossOpen: l.grossOpen.toString(),
            projectedStock: l.projectedStock.toString(),
            openPurchase: l.openPurchase.toString(),
            netRequirement: l.netRequirement.toString(),
            sejongUsableQty: l.sejongUsableQty.toString(),
            transferSuggestedQty: l.transferSuggestedQty.toString(),
            suggestedQty: l.suggestedQty.toString(),
            excessQty: l.excessQty.toString(),
            needDate: l.needDate ? toDateOnlyUtc(l.needDate) : null,
            orderByDate: l.orderByDate ? toDateOnlyUtc(l.orderByDate) : null,
            urgent: l.urgent,
          })),
        },
      },
    });
  }
}

export async function loadM7CatalogFromPrisma(db: Prisma.TransactionClient = prisma): Promise<ItemCatalog> {
  const rows = await db.item.findMany({
    where: { isActive: true },
    include: { conversions: true },
  });

  const m7Items: M7Item[] = [];
  const conversions: {
    itemCode: string;
    bomUnit: string;
    factor: ReturnType<typeof dec>;
    verifiedBy: string | null;
    verifiedAt: Date | null;
  }[] = [];

  for (const r of rows) {
    const code = (r.ecountCode ?? r.ecountItemCode ?? "").trim();
    if (!code) continue;
    m7Items.push({
      ecountCode: code,
      kind: r.kind,
      category: r.category,
      name: r.name,
      spec: r.spec,
      stockUnit: r.stockUnit,
      active: r.isActive,
      inventoryTracked: r.inventoryTracked,
    });
    for (const c of r.conversions) {
      conversions.push({
        itemCode: code,
        bomUnit: c.bomUnit,
        factor: dec(String(c.factor)),
        verifiedBy: c.verifiedBy,
        verifiedAt: c.verifiedAt,
      });
    }
  }

  return new MapCatalog(m7Items, conversions);
}

export async function loadM7ManufacturersFromPrisma(db: Prisma.TransactionClient = prisma): Promise<Manufacturer[]> {
  const rows = await db.manufacturer.findMany({ where: { active: true } });
  return rows.map((m) => ({
    id: m.id,
    code: m.code,
    name: m.name,
    kind: m.kind,
    ecountWarehouseCode: m.ecountWarehouseCode,
    active: m.active,
  }));
}

export async function loadM7RuleSetsFromPrisma(db: Prisma.TransactionClient = prisma): Promise<SupplyRuleSet[]> {
  const rows = await db.supplyRuleSet.findMany({
    include: { rules: true },
    orderBy: { versionNo: "asc" },
  });
  return rows.map((rs) => ({
    id: rs.id,
    manufacturerId: rs.manufacturerId,
    versionNo: rs.versionNo,
    status: rs.status,
    effectiveFrom: rs.effectiveFrom ? fromDateOnlyUtc(rs.effectiveFrom) : null,
    effectiveAt: rs.effectiveAt,
    supersededAt: rs.supersededAt,
    defaultType: rs.defaultType,
    sourceDoc: rs.sourceDoc,
    createdBy: rs.createdBy,
    rules: rs.rules.map((r) => ({
      finishedItemCode: r.finishedItemId,
      materialItemCode: r.materialItemId,
      stage: r.stage,
      procurementType: r.procurementType,
      leadTimeDays: r.leadTimeDays,
      minOrderQty: r.minOrderQty ? dec(String(r.minOrderQty)) : null,
      orderMultiple: dec(String(r.orderMultiple)),
    })),
  }));
}
