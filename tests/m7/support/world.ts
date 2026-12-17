// 테스트 세계: v2 실데이터를 올리고 승인·적용한 뒤 생산발주·차감까지 돌릴 수 있는 메모리 구성.
import { readFileSync } from "node:fs";
import { BomService, APPROVAL_SCOPE, type ApprovalPort } from "../../../src/modules/m7/bom";
import { MemoryBomRepository, MemoryFileStore } from "../../../src/modules/m7/bom/infra/memory";
import { activeAssignment, type ApprovalRecord, type ApproverAssignment } from "../../../src/modules/m7/approval";
import { type Item, MapCatalog, type UnitConversion } from "../../../src/modules/m7/item-master";
import { PlanningApp } from "../../../src/modules/m7/planning-app";
import { MemoryPlanningStore } from "../../../src/modules/m7/planning-app/infra/memory";
import type { Manufacturer, SupplyRuleSet } from "../../../src/modules/m7/supply-rule";
import { NO_OPEN_PURCHASES, type OpenPurchasePort } from "../../../src/modules/m7/mrp";
import { dec } from "../../../src/modules/m7/shared/decimal";
import { catalogAfterRegistration, V2_PATH } from "./fixtures";

export const UPLOADER = "U-SCM-STAFF";
export const APPROVER = "A1-SCM-DIRECTOR";
export const DEPUTY = "A1-DEPUTY";
export const REVIEWER = "A2-CEO";

export class Clock {
  constructor(public t: Date) {}
  now = () => new Date(this.t);
  advanceDays(n: number) { this.t = new Date(this.t.getTime() + n * 86_400_000); }
}

export function idGen(prefix = "id") {
  let n = 0;
  return () => `${prefix}-${String(++n).padStart(5, "0")}`;
}

export class MemoryApprovals implements ApprovalPort {
  records: ApprovalRecord[] = [];
  constructor(public assignments: ApproverAssignment[]) {}
  async activeAssignment(scope: string, at: Date) { return activeAssignment(this.assignments, scope, at); }
  async addRecord(r: ApprovalRecord) { this.records.push(r); }
}

/** A21: 벌크 내용물(BLK-*)과 테이프(ETC-WT-TP-01)는 ECOUNT 재고수량관리 제외로 가정. */
export function applyA21(items: Item[]): Item[] {
  return items.map((i) => (i.ecountCode.startsWith("BLK-") || i.ecountCode === "ETC-WT-TP-01" ? { ...i, inventoryTracked: false } : i));
}

export const MANUFACTURERS: Manufacturer[] = [
  { id: "M-NEWNNEW", code: "NEWNNEW", name: "뉴앤뉴", kind: "CONTRACT", ecountWarehouseCode: "W-NEWNNEW", active: true },
  { id: "M-DIA", code: "DIA", name: "다이아제약", kind: "CONTRACT", ecountWarehouseCode: "W-DIA", active: true },
  { id: "M-SEJONG", code: "SEJONG", name: "세종 자체공장", kind: "OWN_PLANT", ecountWarehouseCode: "W-SEJONG", active: true },
];

const A20 = ["SBX-DSP-004-02", "SBX-DSP-020-01", "SBX-ESI-010-01"];

export function ruleSets(at: Date): SupplyRuleSet[] {
  const base = (id: string, m: string, defaultType: SupplyRuleSet["defaultType"], rules: SupplyRuleSet["rules"]): SupplyRuleSet => ({
    id, manufacturerId: m, versionNo: 1, status: "EFFECTIVE", effectiveFrom: "2026-12-01", effectiveAt: at, supersededAt: null,
    defaultType, sourceDoc: "M7-2 설계 A17~A20", createdBy: UPLOADER, rules,
  });
  const a20 = A20.map((c) => ({ finishedItemCode: null, materialItemCode: c, stage: null, procurementType: "CUSTOMER_CONSIGNED" as const, leadTimeDays: 14, minOrderQty: null, orderMultiple: dec(1) }));
  return [
    base("RS-NEWNNEW-1", "M-NEWNNEW", "MANUFACTURER_TURNKEY", a20), // A17
    base("RS-DIA-1", "M-DIA", "WT_CONSIGNED", [
      ...a20,
      { finishedItemCode: null, materialItemCode: null, stage: "CONTENT", procurementType: "MANUFACTURER_TURNKEY", leadTimeDays: 14, minOrderQty: null, orderMultiple: dec(1) },
    ]), // A18
    base("RS-SEJONG-1", "M-SEJONG", "WT_CONSIGNED", a20), // A19
  ];
}

export async function buildWorld(opts: { now?: Date; catalogItems?: Item[]; conversions?: UnitConversion[]; openPurchases?: OpenPurchasePort; ruleSets?: SupplyRuleSet[] } = {}) {
  const clock = new Clock(opts.now ?? new Date("2026-12-17T01:00:00Z")); // KST 10:00
  const newId = idGen();
  const catalog = opts.catalogItems ? new MapCatalog(opts.catalogItems, opts.conversions ?? []) : new MapCatalog(applyA21((await catalogAfterRegistration()).all()));
  const approvals = new MemoryApprovals([
    { scope: APPROVAL_SCOPE, approverId: APPROVER, deputyId: DEPUTY, reviewerId: REVIEWER, validFrom: new Date("2026-01-01T00:00:00Z"), validTo: null },
  ]);
  const bomRepo = new MemoryBomRepository();
  const bom = new BomService({ repo: bomRepo, approvals, files: new MemoryFileStore(), catalog: async () => catalog, now: clock.now, newId });
  const store = new MemoryPlanningStore();
  const sets = opts.ruleSets ?? ruleSets(new Date("2026-12-01T00:00:00Z"));
  const planning = new PlanningApp({
    store, bom, ruleSets: async () => sets, manufacturers: async () => MANUFACTURERS, catalog: async () => catalog,
    openPurchases: opts.openPurchases ?? NO_OPEN_PURCHASES,
    canConfirm: async (actor, at) => { const a = await approvals.activeAssignment(APPROVAL_SCOPE, at); return !!a && (actor === a.approverId || actor === a.deputyId); },
    now: clock.now, newId,
  });
  return { clock, newId, catalog, approvals, bomRepo, bom, store, planning, sets };
}

/** v2를 올리고 통과한 초안을 모두 승인·적용합니다. */
export async function worldWithEffectiveV2(opts: Parameters<typeof buildWorld>[0] = {}) {
  const w = await buildWorld(opts);
  const up = await w.bom.upload({ file: new Uint8Array(readFileSync(V2_PATH)), fileName: "v2.xlsx", uploadedBy: UPLOADER });
  for (const id of up.createdVersionIds) {
    await w.bom.approve(id, APPROVER);
    const v = await w.bom.getBomVersion(id);
    if (v?.status === "APPROVED") await w.bom.applyNow(id, APPROVER);
  }
  return { ...w, upload: up };
}

export async function addLine(w: Awaited<ReturnType<typeof buildWorld>>, o: { id: string; fg: string; mfr: string; qty: number; due: string; status?: "DRAFT" }) {
  await w.store.saveLine({
    id: o.id, orderId: `PO-${o.id}`, lineNo: 1, manufacturerId: o.mfr, finishedItemCode: o.fg, orderQty: o.qty, dueDate: o.due,
    status: o.status ?? "DRAFT", completedQty: 0, confirmedAt: null, confirmedBy: null,
  });
}
