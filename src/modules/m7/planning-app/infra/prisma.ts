import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { ConsumptionPosting, ExportBatch, ReconIssue } from "../../consumption";
import { MapCatalog, type Item as M7Item, type ItemCatalog } from "../../item-master";
import type { MrpResult, RequirementSnapshot } from "../../mrp";
import type { Completion, ProdLine } from "../../production-order";
import { dec } from "../../shared/decimal";
import type { Manufacturer, SupplyRuleSet } from "../../supply-rule";
import type { PlanningStore, StockSnapshot } from "..";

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

export class PrismaPlanningStore implements PlanningStore {
  async getLine(id: string): Promise<ProdLine | null> {
    const row = await prisma.productionOrderLine.findUnique({
      where: { id },
      include: { order: { select: { manufacturerId: true } } },
    });
    return row ? mapProdLine(row) : null;
  }

  async listLines(): Promise<ProdLine[]> {
    const rows = await prisma.productionOrderLine.findMany({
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
    const row = await prisma.requirementSnapshot.findFirst({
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
    await prisma.$transaction(async (tx) => {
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
    const rows = await prisma.productionCompletion.findMany({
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
    await prisma.$transaction(async (tx) => {
      await tx.productionCompletion.create({
        data: {
          id: c.id,
          poLineId: c.poLineId,
          seq: c.seq,
          qty: c.qty,
          cumulativeQty: c.cumulativeQty,
          completedOn: toDateOnlyUtc(c.completedOn),
          lotNo: c.lotNo,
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
    const rows = await prisma.consumptionPosting.findMany({
      orderBy: [{ postedOn: "asc" }, { id: "asc" }],
    });
    return rows.map((p) => ({
      id: p.id,
      completionId: p.completionId,
      requirementLineId: p.requirementLineId,
      materialItemCode: p.materialItemId,
      warehouseCode: p.warehouseCode,
      qty: dec(String(p.qtyStockUnit)),
      unit: p.unit,
      postingDate: fromDateOnlyUtc(p.postedOn),
      status: p.status,
      exportBatchId: p.exportBatchId,
    }));
  }

  async saveExport(batch: ExportBatch, postingIds: string[]): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.ecountExportBatch.create({
        data: {
          id: batch.id,
          fileSha256: batch.fileSha256,
          blobKey: `exports/${batch.id}.xlsx`,
          rowCount: batch.rowCount,
          createdBy: batch.createdBy,
          createdAt: batch.createdAt,
          uploadedConfirmedAt: batch.confirmedAt,
          uploadedConfirmedBy: batch.confirmedBy,
        },
      });

      if (postingIds.length > 0) {
        const updated = await tx.consumptionPosting.updateMany({
          where: {
            id: { in: postingIds },
            status: "PENDING_EXPORT",
            exportBatchId: null,
          },
          data: { status: "EXPORTED", exportBatchId: batch.id },
        });
        if (updated.count !== postingIds.length) {
          throw new Error("CONCURRENT_EXPORT_CONFLICT");
        }
      }
    });
  }

  async claimPendingForExport(batchId: string, by: string, at: Date): Promise<ConsumptionPosting[]> {
    return prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "ConsumptionPosting"
        WHERE "status" = 'PENDING_EXPORT' AND "exportBatchId" IS NULL
        ORDER BY "postedOn" ASC, "id" ASC
        FOR UPDATE SKIP LOCKED
      `;
      if (locked.length === 0) return [];

      const ids = locked.map((r) => r.id);
      const rows = await tx.consumptionPosting.findMany({
        where: { id: { in: ids } },
        orderBy: [{ postedOn: "asc" }, { id: "asc" }],
      });

      await tx.ecountExportBatch.create({
        data: {
          id: batchId,
          fileSha256: `pending:${batchId}`,
          blobKey: `exports/${batchId}.xlsx`,
          rowCount: rows.length,
          createdBy: by,
          createdAt: at,
        },
      });

      await tx.consumptionPosting.updateMany({
        where: {
          id: { in: ids },
          status: "PENDING_EXPORT",
          exportBatchId: null,
        },
        data: {
          status: "EXPORTED",
          exportBatchId: batchId,
        },
      });

      return rows.map((p) => ({
        id: p.id,
        completionId: p.completionId,
        requirementLineId: p.requirementLineId,
        materialItemCode: p.materialItemId,
        warehouseCode: p.warehouseCode,
        qty: dec(String(p.qtyStockUnit)),
        unit: p.unit,
        postingDate: fromDateOnlyUtc(p.postedOn),
        status: "PENDING_EXPORT" as const,
        exportBatchId: null,
      }));
    });
  }

  async finalizeExport(batch: ExportBatch): Promise<void> {
    await prisma.ecountExportBatch.update({
      where: { id: batch.id },
      data: {
        fileSha256: batch.fileSha256,
        rowCount: batch.rowCount,
      },
    });
  }

  async releaseExportClaim(batchId: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.consumptionPosting.updateMany({
        where: { exportBatchId: batchId, status: "EXPORTED" },
        data: { status: "PENDING_EXPORT", exportBatchId: null },
      });
      await tx.ecountExportBatch.deleteMany({
        where: { id: batchId },
      });
    });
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
      file: new Uint8Array(),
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
    const s = await prisma.stockSnapshotImport.findFirst({
      include: { rows: true },
      orderBy: { asOf: "desc" },
    });
    if (!s) return null;
    return {
      id: s.id,
      fileSha256: s.fileSha256,
      takenAt: s.asOf,
      rows: s.rows.map((r) => ({
        warehouseCode: r.warehouseCode,
        itemCode: r.itemCode,
        qty: dec(String(r.qty)),
      })),
    };
  }

  async findStockBySha(sha: string): Promise<StockSnapshot | null> {
    const s = await prisma.stockSnapshotImport.findUnique({
      where: { fileSha256: sha },
      include: { rows: true },
    });
    if (!s) return null;
    return {
      id: s.id,
      fileSha256: s.fileSha256,
      takenAt: s.asOf,
      rows: s.rows.map((r) => ({
        warehouseCode: r.warehouseCode,
        itemCode: r.itemCode,
        qty: dec(String(r.qty)),
      })),
    };
  }

  async saveStock(s: StockSnapshot): Promise<void> {
    await prisma.stockSnapshotImport.create({
      data: {
        id: s.id,
        fileSha256: s.fileSha256,
        asOf: s.takenAt,
        importedBy: "SYSTEM",
        rows: {
          create: s.rows.map((r) => ({
            warehouseCode: r.warehouseCode,
            itemCode: r.itemCode,
            qty: r.qty.toString(),
          })),
        },
      },
    });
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

  async saveMrpRun(r: MrpResult & { id: string; ranAt: Date; ranBy: string }): Promise<void> {
    const latestStock = await prisma.stockSnapshotImport.findFirst({
      select: { id: true },
      orderBy: { asOf: "desc" },
    });
    await prisma.mrpRun.create({
      data: {
        id: r.id,
        runAt: r.ranAt,
        asOfStockId: latestStock?.id ?? "NONE",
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
            suggestedQty: l.suggestedQty.toString(),
            needDate: l.needDate ? toDateOnlyUtc(l.needDate) : null,
            orderByDate: l.orderByDate ? toDateOnlyUtc(l.orderByDate) : null,
            urgent: l.urgent,
          })),
        },
      },
    });
  }
}

export async function loadM7CatalogFromPrisma(): Promise<ItemCatalog> {
  const rows = await prisma.item.findMany({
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

export async function loadM7ManufacturersFromPrisma(): Promise<Manufacturer[]> {
  const rows = await prisma.manufacturer.findMany({ where: { active: true } });
  return rows.map((m) => ({
    id: m.id,
    code: m.code,
    name: m.name,
    kind: m.kind,
    ecountWarehouseCode: m.ecountWarehouseCode,
    active: m.active,
  }));
}

export async function loadM7RuleSetsFromPrisma(): Promise<SupplyRuleSet[]> {
  const rows = await prisma.supplyRuleSet.findMany({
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
