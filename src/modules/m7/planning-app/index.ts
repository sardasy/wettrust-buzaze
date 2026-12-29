// planning-app: 생산발주 확정·완료 입력·차감 엑셀·재고 스냅숏·MRP 실행을 여러 모듈에 걸쳐 묶는 유일한 곳.
// 각 모듈은 서로를 모르고, 이 계층만 순서와 트랜잭션 경계를 정합니다.
import type { BomVersionRecord } from "../bom";
import type { ItemCatalog } from "../item-master";
import { canRefix, type Completion, type CompletionInput, planCompletion, type ProdLine } from "../production-order";
import { effectiveRuleSet, matchRule, type Manufacturer, type SupplyRuleSet } from "../supply-rule";
import {
  buildSnapshot, containerRuleForStage, cumulativeRequirement, type MrpResult, type OpenPurchasePort, type OpenTransfer, type RequirementSnapshot, runMrp, type SnapshotError,
} from "../mrp";
import { dec } from "../shared/decimal";
import {
  buildEcountExport, postingsForCompletion, type ConsumptionPosting, type ExportBatch, negativeIssues, projectedStock, type ReconIssue, type StockRow,
} from "../consumption";
import { sha256 } from "../shared/hash";
import { isReflectedInStock, kstDate } from "../shared/time";
import { isDeductionInStock, stockAsOf, type StockSnapshot } from "./stock-cutoff";

export * from "./stock-cutoff";

export interface BomQuery {
  getEffectiveBom(fgCode: string, at: Date): Promise<BomVersionRecord | null>;
}

export type BuildExport = (postings: ConsumptionPosting[], id?: string, by?: string, at?: Date) => Promise<ExportBatch | null>;

export interface StockImportOptions {
  importedBy?: string;
  replaceWarehouses?: string[];
  takenAt?: Date;
}

export type StockImportWriteOptions = StockImportOptions & { legacyFileSha256?: string };

export interface StockImportResult {
  duplicate: boolean;
  snapshot: StockSnapshot;
  carriedRows: number;
  /** 더 새로운 자료가 있어 현재고에 반영하지 않은 창고 */
  olderWarehouses?: string[];
}

export function matchesLegacyStock(snapshot: StockSnapshot, input: StockSnapshot, warehouses: string[]) {
  const selected = new Set(warehouses);
  const rows = snapshot.rows.filter((row) => selected.has(row.warehouseCode));
  const key = (row: StockRow) => JSON.stringify([row.warehouseCode, row.itemCode]);
  const quantities = new Map(rows.map((row) => [key(row), row.qty]));
  return rows.length === input.rows.length && input.rows.every((row) => quantities.get(key(row))?.eq(row.qty));
}

/** 이 계층이 쓰는 저장소. Prisma 어댑터는 메서드 하나를 한 트랜잭션으로 구현합니다. */
export interface PlanningStore {
  getLine(id: string): Promise<ProdLine | null>;
  listLines(): Promise<ProdLine[]>;
  saveLine(line: ProdLine): Promise<void>;
  activeSnapshot(lineId: string): Promise<RequirementSnapshot | null>;
  /** 이전 ACTIVE를 SUPERSEDED로, 새 스냅숏을 ACTIVE로, 라인 상태 저장을 한 트랜잭션에서. */
  saveSnapshot(s: RequirementSnapshot, line: ProdLine): Promise<void>;
  completions(lineId: string): Promise<Completion[]>;
  /** 완료·전기·예외·라인 캐시를 한 트랜잭션에서. sourceKey 고유 제약이 최종 방어선. */
  saveCompletion(c: Completion, postings: ConsumptionPosting[], issues: ReconIssue[], line: ProdLine): Promise<void>;
  postings(): Promise<ConsumptionPosting[]>;
  createExport(build: BuildExport): Promise<ExportBatch | null>;
  getExport(id: string): Promise<ExportBatch | null>;
  confirmExport(id: string, by: string, at: Date): Promise<void>;
  latestStock(): Promise<StockSnapshot | null>;
  importStock(input: StockSnapshot, options: StockImportWriteOptions): Promise<StockImportResult>;
  issues(): Promise<ReconIssue[]>;
  openTransfers?(): Promise<OpenTransfer[]>;
  saveMrpRun(r: MrpResult & { id: string; ranAt: Date; ranBy: string; asOfStockId: string }): Promise<void>;
}

export interface PlanningDeps {
  store: PlanningStore;
  bom: BomQuery;
  ruleSets: () => Promise<SupplyRuleSet[]>;
  manufacturers: () => Promise<Manufacturer[]>;
  catalog: () => Promise<ItemCatalog>;
  openPurchases: OpenPurchasePort;
  /** 라인 확정·재확정 권한(A32: M7-1 단일 승인자·대리). approval 모듈의 활성 지정으로 판정합니다. */
  canConfirm: (actorId: string, at: Date) => Promise<boolean>;
  now: () => Date;
  newId: () => string;
}

export class PlanningError extends Error {
  constructor(public code: string, message: string, public details: unknown = null) {
    super(message);
  }
}

export class PlanningApp {
  constructor(private d: PlanningDeps) {}

  private async mfr(id: string) {
    const m = (await this.d.manufacturers()).find((x) => x.id === id);
    if (!m) throw new PlanningError("NO_MANUFACTURER", "제조소가 없습니다");
    return m;
  }

  private async snapshotFor(line: ProdLine, by: string, reason: string | null) {
    const now = this.d.now();
    if (!(await this.d.canConfirm(by, now))) throw new PlanningError("NOT_APPROVER", "라인 확정은 승인자 또는 대리 승인자만 할 수 있습니다");
    const bom = await this.d.bom.getEffectiveBom(line.finishedItemCode, now);
    if (!bom) throw new PlanningError("NO_EFFECTIVE_BOM", `${line.finishedItemCode}에 적용 중인 BOM이 없습니다`);
    const rs = effectiveRuleSet(await this.d.ruleSets(), line.manufacturerId, now);
    if (!rs) throw new PlanningError("NO_SUPPLY_RULE_SET", "제조소에 적용 중인 공급 규칙 세트가 없습니다");
    const r = buildSnapshot({
      id: this.d.newId(), newLineId: this.d.newId, poLine: line, bom, ruleSet: rs, catalog: await this.d.catalog(), fixedBy: by, fixedAt: now, reason,
    });
    if (!r.ok) throw new PlanningError("SNAPSHOT_REJECTED", "라인을 확정할 수 없습니다", r.errors satisfies SnapshotError[]);
    return r.snapshot;
  }

  /** 입고 확인 수량을 제조소의 ECOUNT 창고 기준으로 바꿉니다. */
  private async receipts(mfrs: Manufacturer[]) {
    const warehouseOf = new Map(mfrs.map((m) => [m.id, m.ecountWarehouseCode]));
    return ((await this.d.openPurchases.listReceipts?.()) ?? []).flatMap((r) => {
      const warehouseCode = warehouseOf.get(r.manufacturerId);
      return warehouseCode ? [{ warehouseCode, itemCode: r.materialItemCode, qty: r.qty, receivedOn: r.receivedOn }] : [];
    });
  }

  /**
   * 확정 전 소요량 미리보기. 저장하지 않고 권한도 요구하지 않습니다.
   * 공급 규칙·단위 환산이 다 갖춰지면 확정 때와 같은 계산(buildSnapshot)을,
   * 아니면 BOM 단위 비례 추정치를 돌려주고 막힌 이유를 errors에 담습니다.
   */
  async previewRequirements(input: { finishedItemCode: string; orderQty: number; manufacturerId?: string | null }) {
    const now = this.d.now();
    const bom = await this.d.bom.getEffectiveBom(input.finishedItemCode, now);
    if (!bom) {
      return {
        finishedItemCode: input.finishedItemCode,
        orderQty: input.orderQty,
        exact: false,
        bomVersionId: null,
        baseQty: null,
        lines: [],
        errors: [{ code: "NO_EFFECTIVE_BOM", materialItemCode: "", message: `${input.finishedItemCode}에 적용 중인 BOM이 없습니다` }],
        warnings: [] as string[],
      };
    }
    const errors: { code: string; materialItemCode: string; message: string }[] = [];
    if (input.manufacturerId) {
      const rs = effectiveRuleSet(await this.d.ruleSets(), input.manufacturerId, now);
      if (!rs) {
        errors.push({ code: "NO_SUPPLY_RULE_SET", materialItemCode: "", message: "제조소에 적용 중인 공급 규칙 세트가 없습니다" });
      } else {
        const r = buildSnapshot({
          id: "preview", newLineId: () => "preview", poLine: { id: "preview", finishedItemCode: input.finishedItemCode, orderQty: input.orderQty },
          bom, ruleSet: rs, catalog: await this.d.catalog(), fixedBy: "preview", fixedAt: now,
        });
        if (r.ok) {
          return {
            finishedItemCode: input.finishedItemCode,
            orderQty: input.orderQty,
            exact: true,
            bomVersionId: bom.id,
            baseQty: bom.baseQty,
            lines: r.snapshot.lines.map((l) => ({
              bomLineNo: l.bomLineNo, materialItemCode: l.materialItemCode, stage: l.stage, procurementType: l.procurementType as string | null,
              qty: l.grossStockQty.toString(), unit: l.stockUnit, tracked: l.tracked,
            })),
            errors: [],
            warnings: r.snapshot.warnings,
          };
        }
        errors.push(...r.errors);
      }
    }
    // 추정치: BOM 단위 그대로, 인박스 규칙은 비례로 근사
    const lines = bom.lines.map((l) => {
      const rule = containerRuleForStage(l.stage);
      const qty = cumulativeRequirement(
        { baseQty: bom.baseQty, qtyPerBase: l.qtyPerBase, lossRatePct: l.lossRatePct, containerRule: rule === "PER_INNER_BOX" ? "PROPORTIONAL" : rule, innerPerCarton: null, bomUnit: l.unit, conversionFactor: dec(1) },
        input.orderQty,
      );
      return { bomLineNo: l.lineNo, materialItemCode: l.materialItemCode, stage: l.stage, procurementType: null as string | null, qty: qty.toString(), unit: l.unit, tracked: true };
    });
    return { finishedItemCode: input.finishedItemCode, orderQty: input.orderQty, exact: false, bomVersionId: bom.id, baseQty: bom.baseQty, lines, errors, warnings: [] as string[] };
  }

  /** 라인 확정: 적용 중 BOM과 공급 규칙으로 스냅숏을 고정합니다(FF-13·FF-17·FF-18). */
  async confirmLine(lineId: string, by: string) {
    const line = await this.d.store.getLine(lineId);
    if (!line) throw new PlanningError("NOT_FOUND", "라인이 없습니다");
    if (line.status !== "DRAFT") throw new PlanningError("NOT_DRAFT", "초안 라인만 확정할 수 있습니다");
    const snap = await this.snapshotFor(line, by, null);
    const now = this.d.now();
    const next: ProdLine = { ...line, status: "CONFIRMED", confirmedAt: now, confirmedBy: by };
    await this.d.store.saveSnapshot(snap, next);
    return snap;
  }

  /** 재확정: 완료 입력 전에만, 사유 필수. */
  async refix(lineId: string, by: string, reason: string) {
    if (!reason.trim()) throw new PlanningError("REASON_REQUIRED", "재확정 사유가 필요합니다");
    const line = await this.d.store.getLine(lineId);
    if (!line) throw new PlanningError("NOT_FOUND", "라인이 없습니다");
    if (!canRefix(line, await this.d.store.completions(lineId))) throw new PlanningError("CANNOT_REFIX", "완료가 들어간 라인은 다시 확정할 수 없습니다. 남은 수량을 새 라인으로 나누세요");
    const snap = await this.snapshotFor(line, by, reason);
    await this.d.store.saveSnapshot(snap, line);
    return snap;
  }

  /** 생산완료 입력 → 차감 전기 → 음수 예상 재고 예외. 같은 sourceKey는 한 번만(FF-16). */
  async registerCompletion(lineId: string, input: CompletionInput, carton?: { cartons: number }) {
    const line = await this.d.store.getLine(lineId);
    if (!line) throw new PlanningError("NOT_FOUND", "라인이 없습니다");
    const snap = await this.d.store.activeSnapshot(lineId);
    if (!snap) throw new PlanningError("NO_SNAPSHOT", "확정 스냅숏이 없는 라인입니다");
    const existing = await this.d.store.completions(lineId);
    const plan = planCompletion(line, existing, input, carton ? { cartons: carton.cartons, baseQty: snap.baseQty } : undefined);
    if (!plan.ok) {
      if (plan.code === "DUPLICATE_SOURCE_KEY") return { duplicate: true as const, completion: existing.find((c) => c.sourceKey === input.sourceKey)! };
      throw new PlanningError(plan.code, plan.message);
    }
    const completion: Completion = { ...plan.completion, id: this.d.newId() };
    const mfr = await this.mfr(line.manufacturerId);
    const postings = postingsForCompletionSafe(snap, completion, plan.prevCumulative, mfr.ecountWarehouseCode, this.d.newId);
    const stock = await this.d.store.latestStock();
    // 반영 완료로 표시했어도 그 뒤 재고를 올리지 않았으면 아직 빼야 합니다(ADR-004).
    const unreflected = [...await this.d.store.postings(), ...postings]
      .filter((p) => p.status !== "CONFIRMED_IN_ECOUNT" || !isDeductionInStock(p, stock));
    const received = (await this.receipts(await this.d.manufacturers()))
      .filter((r) => !isReflectedInStock(r.receivedOn, stockAsOf(stock, r.warehouseCode)));
    // 엑셀로 내보낸 이동은 두 창고 재고에 각각 더하고 뺍니다. 지시만 한 이동은 아직 움직이지 않은 것으로 봅니다.
    const moved = ((await this.d.store.openTransfers?.()) ?? []).filter((t) => t.status !== "PLANNED").flatMap((t) => [
      { warehouseCode: t.fromWarehouseCode, itemCode: t.materialItemCode, qty: t.qty.neg(), date: t.expectedDate },
      { warehouseCode: t.toWarehouseCode, itemCode: t.materialItemCode, qty: t.qty, date: t.expectedDate },
    ]).filter((m) => !isReflectedInStock(m.date, stockAsOf(stock, m.warehouseCode)));
    const proj = projectedStock([...(stock?.rows ?? []), ...received, ...moved], unreflected);
    const issues = negativeIssues(proj, postings, await this.d.store.issues(), this.d.now());
    const next: ProdLine = { ...line, completedQty: completion.cumulativeQty, status: plan.newStatus };
    await this.d.store.saveCompletion(completion, postings, issues, next);
    return { duplicate: false as const, completion, postings, issues };
  }

  /** 차감 엑셀 만들기. ECOUNT에는 사람이 올립니다(FF-19). 동시 요청 시 이중 차감을 막기 위해 선점 트랜잭션을 사용합니다. */
  async exportDeductions(by: string) {
    const batchId = this.d.newId();
    const now = this.d.now();
    return this.d.store.createExport(async (postings, id = batchId, actor = by, at = now) =>
      (await buildEcountExport(postings, id, actor, at))?.batch ?? null
    );
  }

  async downloadExport(batchId: string) {
    const batch = await this.d.store.getExport(batchId);
    if (!batch?.file.length) throw new PlanningError("NOT_FOUND", "다운로드할 차감 엑셀 파일이 없습니다");
    return batch;
  }

  async confirmExport(batchId: string, by: string) {
    const b = await this.d.store.getExport(batchId);
    if (!b) throw new PlanningError("NOT_FOUND", "차감 엑셀 배치가 없습니다");
    if (b.confirmedAt) return;
    if (b.fileSha256.startsWith("pending:")) throw new PlanningError("EXPORT_PENDING", "차감 엑셀을 먼저 생성하세요");
    await this.d.store.confirmExport(batchId, by, this.d.now());
  }

  /** ECOUNT 재고 엑셀 업로드. 같은 파일은 적용 창고별로 한 번만 반영합니다(FF-16). */
  async importStockSnapshot(file: Uint8Array, rows: StockRow[], options: StockImportOptions = {}) {
    const fileSha256 = sha256(file);
    const warehouses = options.replaceWarehouses?.slice().sort();
    const scopedHash = warehouses ? sha256(JSON.stringify([fileSha256, warehouses])) : fileSha256;
    return this.d.store.importStock(
      { id: this.d.newId(), fileSha256: scopedHash, takenAt: options.takenAt ?? this.d.now(), uploadedAt: this.d.now(), rows },
      { ...options, legacyFileSha256: warehouses ? fileSha256 : undefined },
    );
  }

  async calculateMrp(now = this.d.now()) {
    const mfrs = await this.d.manufacturers();
    const stock = await this.d.store.latestStock();
    const lines = (await this.d.store.listLines()).filter((l) => ["DRAFT", "CONFIRMED", "IN_PRODUCTION"].includes(l.status));
    const sets = await this.d.ruleSets();
    const demands = [];
    for (const l of lines) {
      const snap = await this.d.store.activeSnapshot(l.id);
      if (!snap) continue; // 초안 라인은 확정 전이라 스냅숏이 없음 → 미확정 참고에서 제외(가정 I-8)
      demands.push({ poLineId: l.id, manufacturerId: l.manufacturerId, dueDate: l.dueDate, status: l.status as "DRAFT" | "CONFIRMED" | "IN_PRODUCTION", orderQty: l.orderQty, completedQty: l.completedQty, lines: snap.lines });
    }
    const sejongMfr = mfrs.find((m) => m.code === "SEJONG");
    const openTransfers = (await this.d.store.openTransfers?.()) ?? [];
    const stockRows = stock?.rows ?? [];
    const postings = await this.d.store.postings();
    const warehouses = new Set([
      ...mfrs.map((m) => m.ecountWarehouseCode), ...stockRows.map((r) => r.warehouseCode), ...postings.map((p) => p.warehouseCode),
      ...openTransfers.flatMap((t) => [t.fromWarehouseCode, t.toWarehouseCode]),
    ]);
    const stockAsOfByWarehouse: Record<string, string> = {};
    for (const wh of [...warehouses].sort()) {
      const asOf = stockAsOf(stock, wh);
      if (asOf) stockAsOfByWarehouse[wh] = asOf;
    }
    const result = runMrp({
      today: kstDate(now),
      stockSnapshotId: stock?.id ?? "NONE",
      stockAsOfByWarehouse,
      warehouseOf: Object.fromEntries(mfrs.map((m) => [m.id, m.ecountWarehouseCode])),
      storageWarehouseCode: sejongMfr?.ecountWarehouseCode,
      stock: stockRows,
      // 반영 완료 표시와 관계없이 모두 넘깁니다. 재고에 들어 있는지는 창고 기준일과 내보낸 시각으로 판단합니다.
      unpostedPostings: postings.map((p) => ({ warehouseCode: p.warehouseCode, itemCode: p.materialItemCode, qty: p.qty, postingDate: p.postingDate, inStock: isDeductionInStock(p, stock) })),
      receipts: await this.receipts(mfrs),
      openPurchases: await this.d.openPurchases.listOpen(),
      openTransfers,
      params: (material, manufacturerId) => {
        const rs = effectiveRuleSet(sets, manufacturerId, now);
        const m = rs && matchRule(rs, { finishedItemCode: "", materialItemCode: material, stage: "CONTENT" });
        return m && m.matchedBy === "MATERIAL" ? { leadTimeDays: m.leadTimeDays, minOrderQty: m.minOrderQty, orderMultiple: m.orderMultiple } : undefined;
      },
      demands,
    });
    return { ...result, asOfStockId: stock?.id ?? "NONE" };
  }

  /** MRP 실행 결과를 이력으로 저장합니다(FF-12). */
  async runMrp(by: string) {
    const now = this.d.now();
    const result = await this.calculateMrp(now);
    const run = { ...result, id: this.d.newId(), ranAt: now, ranBy: by };
    await this.d.store.saveMrpRun(run);
    return run;
  }
}

function postingsForCompletionSafe(snap: RequirementSnapshot, c: Completion, prev: number, wh: string, newId: () => string) {
  return postingsForCompletion({ snapshot: snap, completion: c, prevCumulative: prev, newCumulative: c.cumulativeQty, warehouseCode: wh, newId });
}
