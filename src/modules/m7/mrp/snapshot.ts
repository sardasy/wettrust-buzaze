// 생산발주 라인 확정 시 소요 스냅숏(ADR-M7-06). BOM 버전 ID와 공급 규칙 세트 버전을 고정하고 규칙 매칭 결과를 복사합니다.
import type { BomVersionRecord } from "../bom";
import { type ItemCatalog, resolveConversion } from "../item-master";
import { matchRule, type ProcurementType, type SupplyRuleSet } from "../supply-rule";
import { type Decimal, dec } from "../shared/decimal";
import { type ContainerRule, containerRuleForStage, cumulativeRequirement, type ReqCalcLine } from "./requirement";
import type { PackagingStage } from "../bom";

export const CALC_VERSION = "MRP-1";

export interface RequirementLine extends ReqCalcLine {
  id: string;
  bomLineNo: string;
  materialItemCode: string;
  stage: PackagingStage;
  procurementType: ProcurementType;
  stockUnit: string;
  grossStockQty: Decimal; // f(orderQty)
  tracked: boolean; // ECOUNT 재고수량관리 대상
}

export interface RequirementSnapshot {
  id: string;
  poLineId: string;
  bomVersionId: string;
  supplyRuleSetId: string;
  orderQty: number;
  baseQty: number;
  calcVersion: string;
  status: "ACTIVE" | "SUPERSEDED";
  fixedAt: Date;
  fixedBy: string;
  reason: string | null;
  lines: RequirementLine[];
  warnings: string[];
}

export type SnapshotError = { code: "UNMATCHED_SUPPLY_RULE" | "UNVERIFIED_CONVERSION" | "MISSING_CONVERSION"; materialItemCode: string; message: string };

export function buildSnapshot(input: {
  id: string;
  newLineId: () => string;
  poLine: { id: string; finishedItemCode: string; orderQty: number };
  bom: BomVersionRecord;
  ruleSet: SupplyRuleSet;
  catalog: ItemCatalog;
  fixedBy: string;
  fixedAt: Date;
  reason?: string | null;
}): { ok: true; snapshot: RequirementSnapshot } | { ok: false; errors: SnapshotError[] } {
  const { bom, ruleSet, catalog } = input;
  const errors: SnapshotError[] = [];
  const warnings: string[] = [];
  // 카톤당 인박스 수 = 인박스 부모 줄(정수 라인 No.) 소요량(A24)
  const innerParent = bom.lines.find((l) => l.stage === "INNER_BOX" && /^\d+$/.test(l.lineNo));
  const ipc = innerParent && innerParent.qtyPerBase.isInteger() && innerParent.qtyPerBase.gt(0) ? innerParent.qtyPerBase : null;
  const lines: RequirementLine[] = [];
  for (const l of bom.lines) {
    const match = matchRule(ruleSet, { finishedItemCode: bom.finishedItemCode, materialItemCode: l.materialItemCode, stage: l.stage });
    if (!match) errors.push({ code: "UNMATCHED_SUPPLY_RULE", materialItemCode: l.materialItemCode, message: `${l.materialItemCode}에 맞는 공급 규칙이 없습니다` });
    const conv = resolveConversion(catalog, l.materialItemCode, l.unit);
    if (conv.status === "MISSING" || conv.status === "UNVERIFIED") {
      errors.push({ code: conv.status === "MISSING" ? "MISSING_CONVERSION" : "UNVERIFIED_CONVERSION", materialItemCode: l.materialItemCode, message: `${l.materialItemCode} 단위 ${l.unit} 환산이 확인되지 않았습니다` });
    }
    if (!match || !("factor" in conv)) continue;
    let containerRule: ContainerRule = containerRuleForStage(l.stage);
    if (containerRule === "PER_INNER_BOX" && (!ipc || !dec(bom.baseQty).mod(ipc).isZero())) {
      containerRule = "PROPORTIONAL";
      warnings.push(`${l.lineNo} ${l.materialItemCode}: 기준수량 ${bom.baseQty}이 카톤당 인박스 수로 나눠떨어지지 않아 비례로 계산합니다`);
    }
    const item = catalog.get(l.materialItemCode);
    const calc: ReqCalcLine = {
      baseQty: bom.baseQty, qtyPerBase: l.qtyPerBase, lossRatePct: l.lossRatePct, containerRule,
      innerPerCarton: containerRule === "PER_INNER_BOX" ? ipc : null, bomUnit: l.unit, conversionFactor: conv.factor,
    };
    lines.push({
      ...calc, id: input.newLineId(), bomLineNo: l.lineNo, materialItemCode: l.materialItemCode, stage: l.stage,
      procurementType: match.procurementType, stockUnit: item?.stockUnit ?? l.unit,
      grossStockQty: cumulativeRequirement(calc, input.poLine.orderQty), tracked: item?.inventoryTracked ?? true,
    });
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    snapshot: {
      id: input.id, poLineId: input.poLine.id, bomVersionId: bom.id, supplyRuleSetId: ruleSet.id, orderQty: input.poLine.orderQty,
      baseQty: bom.baseQty, calcVersion: CALC_VERSION, status: "ACTIVE", fixedAt: input.fixedAt, fixedBy: input.fixedBy,
      reason: input.reason ?? null, lines, warnings,
    },
  };
}

