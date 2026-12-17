// 소요량 함수 f(q): 누적 포장 수 q까지 필요한 총량(재고 단위). 분할 생산은 차분으로 계산합니다(ADR-M7-05).
// DB·시간·외부 상태를 읽지 않는 순수 함수이며 Decimal만 씁니다(FF-23).
import { Decimal, dec } from "../shared/decimal";
import type { PackagingStage } from "../shared/stage";

export type ContainerRule = "PROPORTIONAL" | "PER_OUTER_BOX" | "PER_INNER_BOX";

export interface ReqCalcLine {
  baseQty: number; // 카톤당 포장 수
  qtyPerBase: Decimal; // 카톤당 소요량(BOM 단위)
  lossRatePct: Decimal;
  containerRule: ContainerRule;
  innerPerCarton: Decimal | null; // PER_INNER_BOX일 때 카톤당 인박스 수
  bomUnit: string;
  conversionFactor: Decimal; // BOM 단위 → 재고 단위
}

const COUNT_UNITS = new Set(["EA", "매", "SET"]);

export function containerRuleForStage(stage: PackagingStage): ContainerRule {
  if (stage === "OUTER_BOX" || stage === "SHIPPING_UNIT") return "PER_OUTER_BOX";
  if (stage === "INNER_BOX") return "PER_INNER_BOX";
  return "PROPORTIONAL";
}

/** f(q), 재고 단위. q는 0 이상 정수 포장 수. */
export function cumulativeRequirement(line: ReqCalcLine, q: number): Decimal {
  if (!Number.isSafeInteger(q) || q < 0) throw new Error(`누적 수량은 0 이상 정수여야 합니다: ${q}`);
  const Q = dec(q);
  const base = dec(line.baseQty);
  let raw: Decimal;
  switch (line.containerRule) {
    case "PER_OUTER_BOX":
      raw = Q.div(base).ceil().mul(line.qtyPerBase);
      break;
    case "PER_INNER_BOX": {
      const ipc = line.innerPerCarton ?? dec(0);
      const perInner = base.div(ipc); // 인박스당 포장 수(나눠떨어짐을 확정 때 확인)
      raw = Q.div(perInner).ceil().mul(line.qtyPerBase.div(ipc));
      break;
    }
    default:
      raw = Q.mul(line.qtyPerBase).div(base);
  }
  const withLoss = raw.mul(dec(1).plus(line.lossRatePct.div(100)));
  const rounded = COUNT_UNITS.has(line.bomUnit) ? withLoss.ceil() : withLoss.toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
  return rounded.mul(line.conversionFactor).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
}

/** k번째 완료의 소모량 = f(누적_k) − f(누적_(k−1)). 역분개(누적 감소)는 음수가 됩니다. */
export function consumptionDelta(line: ReqCalcLine, prevCumulative: number, newCumulative: number): Decimal {
  return cumulativeRequirement(line, newCumulative).minus(cumulativeRequirement(line, prevCumulative));
}

/** 남은 소요량 = f(orderQty) − f(completedQty), 0 미만은 0. */
export function remainingRequirement(line: ReqCalcLine, orderQty: number, completedQty: number): Decimal {
  const r = cumulativeRequirement(line, orderQty).minus(cumulativeRequirement(line, completedQty));
  return Decimal.max(r, 0);
}
