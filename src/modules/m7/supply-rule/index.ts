// supply-rule: 제조소별 버전 규칙 세트. 승인된 세트는 바꾸지 않고 새 버전을 만듭니다(ADR-M7-08).
import type { PackagingStage } from "../shared/stage";
import { Decimal, dec } from "../shared/decimal";
import { kstDate } from "../shared/time";

export type ProcurementType = "WT_CONSIGNED" | "MANUFACTURER_TURNKEY" | "CUSTOMER_CONSIGNED";
export type ManufacturerKind = "CONTRACT" | "OWN_PLANT";
export type RuleSetStatus = "DRAFT" | "APPROVED" | "EFFECTIVE" | "SUPERSEDED" | "REJECTED";

export interface Manufacturer {
  id: string;
  code: string; // NEWNNEW, DIA, SEJONG
  name: string;
  kind: ManufacturerKind;
  ecountWarehouseCode: string;
  active: boolean;
}

export interface SupplyRule {
  finishedItemCode: string | null;
  materialItemCode: string | null;
  stage: PackagingStage | null;
  procurementType: ProcurementType;
  leadTimeDays: number; // 기본 14(A25)
  minOrderQty: Decimal | null;
  orderMultiple: Decimal; // 기본 1
  note?: string | null;
}

export interface SupplyRuleSet {
  id: string;
  manufacturerId: string;
  versionNo: number;
  status: RuleSetStatus;
  effectiveFrom: string | null; // YYYY-MM-DD KST
  effectiveAt: Date | null;
  supersededAt: Date | null;
  defaultType: ProcurementType | null;
  sourceDoc: string | null;
  createdBy: string;
  rules: SupplyRule[];
}

export interface RuleMatch {
  procurementType: ProcurementType;
  leadTimeDays: number;
  minOrderQty: Decimal | null;
  orderMultiple: Decimal;
  matchedBy: "FG_MATERIAL" | "MATERIAL" | "STAGE" | "DEFAULT";
}

export const DEFAULT_LEAD_TIME_DAYS = 14;

/** 우선순위: 완제품+자재 > 자재 > 포장 단계 > 세트 기본값. 없으면 null(라인 확정 거부, FF-18). */
export function matchRule(set: SupplyRuleSet, q: { finishedItemCode: string; materialItemCode: string; stage: PackagingStage }): RuleMatch | null {
  const pick = (r: SupplyRule | undefined, by: RuleMatch["matchedBy"]): RuleMatch | null =>
    r ? { procurementType: r.procurementType, leadTimeDays: r.leadTimeDays, minOrderQty: r.minOrderQty, orderMultiple: r.orderMultiple, matchedBy: by } : null;
  return (
    pick(set.rules.find((r) => r.finishedItemCode === q.finishedItemCode && r.materialItemCode === q.materialItemCode), "FG_MATERIAL") ??
    pick(set.rules.find((r) => !r.finishedItemCode && r.materialItemCode === q.materialItemCode && !r.stage), "MATERIAL") ??
    pick(set.rules.find((r) => !r.finishedItemCode && !r.materialItemCode && r.stage === q.stage), "STAGE") ??
    (set.defaultType
      ? { procurementType: set.defaultType, leadTimeDays: DEFAULT_LEAD_TIME_DAYS, minOrderQty: null, orderMultiple: dec(1), matchedBy: "DEFAULT" }
      : null)
  );
}

/** 날짜 시점에 적용 중인 세트(적용 시각 ≤ at < 대체 시각). */
export function effectiveRuleSet(sets: SupplyRuleSet[], manufacturerId: string, at: Date): SupplyRuleSet | null {
  return (
    sets.find((s) => s.manufacturerId === manufacturerId && s.effectiveAt && s.effectiveAt <= at && (!s.supersededAt || at < s.supersededAt)) ?? null
  );
}

export function dueRuleSets(sets: SupplyRuleSet[], now: Date) {
  const today = kstDate(now);
  return sets.filter((s) => s.status === "APPROVED" && s.effectiveFrom !== null && s.effectiveFrom <= today);
}
