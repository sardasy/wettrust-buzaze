/**
 * Q07 (TRACE-01 · TRACE-02): 발주행 중심 주문~정산·지급 전체 이력 재구성 및 전망 재고 순수 도메인 모듈.
 * - Prisma/pg import 금지 (모듈 경계 준수).
 * - 수량(생산·입고·창고실재고·전망)과 금액(정산 연결·부분 정산·미지급·지급/마감 완료)을 완전히 분리한다.
 */

export interface OrderLineForecastInput {
  /** 생산발주행 주문/계획 수량 (예: 1,000) */
  orderedQty: number;
  /** 생산완료 누적 수량 (예: 600 — 이후 창고이동이 발생해도 다시 차감하지 않음) */
  completedQty: number;
  /** 현재 창고 실재고 (예: 800 — 불변) */
  warehouseOnHandQty: number;
  /** 창고 실재고 중 이 발주행에 귀속 확인된 입고량 (예: 350) */
  attributedWarehouseReceiptQty: number;
  /** 아직 발주행 귀속이 확인되지 않은 창고 입고량 (예: 귀속 전 350 → 귀속 후 0) */
  unattributedWarehouseReceiptQty: number;
  /** 창고 입고를 거치지 않은 직출하 완료 수량 (기본 0) */
  directShippedQty?: number;
  /** 별도 조기 종료 수량 (기본 0) */
  earlyClosedQty?: number;
  /** 입고 이후 발생한 창고 간 이동 수량 (생산완료량에서 재차감 금지 검증용) */
  subsequentTransferQty?: number;
}

export interface OrderLineForecastResult {
  orderedQty: number;
  effectiveCompletedQty: number;
  warehouseOnHandQty: number;
  remainingProductionQty: number;
  unattributedWarehouseReceiptQty: number;
  forecastHidden: boolean;
  completedUnreceivedQty: number | null;
  projectedStockQty: number | null;
}

/**
 * MASTER-PRD 첫 통합 인수 성공 조건(1,000개 사례):
 * - 주문 1,000, 생산 600, 창고 실재고 800 중 입고분 350이 미귀속이면 전망 합계를 숨긴다(projectedStockQty = null).
 * - 귀속 후: 미생산 400, 완료 미입고 250(= 600 - 350), 전망 합계 1,450(= 800 + 250 + 400). 실재고 800은 불변.
 * - 이후 창고이동(subsequentTransferQty)은 생산완료량에서 다시 차감하지 않는다.
 */
export function calculateOrderLineForecast(
  input: OrderLineForecastInput
): OrderLineForecastResult {
  // 이후 창고이동은 생산완료량에서 절대 재차감하지 않는다
  const effectiveCompletedQty = Math.max(0, input.completedQty);
  const earlyClosed = Math.max(0, input.earlyClosedQty ?? 0);
  const directShipped = Math.max(0, input.directShippedQty ?? 0);
  const remainingProductionQty = Math.max(
    0,
    input.orderedQty - earlyClosed - effectiveCompletedQty
  );
  const unattributed = Math.max(0, input.unattributedWarehouseReceiptQty);

  if (unattributed > 0) {
    return {
      orderedQty: input.orderedQty,
      effectiveCompletedQty,
      warehouseOnHandQty: input.warehouseOnHandQty,
      remainingProductionQty,
      unattributedWarehouseReceiptQty: unattributed,
      forecastHidden: true,
      completedUnreceivedQty: null,
      projectedStockQty: null,
    };
  }

  const attributed = Math.max(0, input.attributedWarehouseReceiptQty);
  const completedUnreceivedQty = Math.max(
    0,
    effectiveCompletedQty - directShipped - attributed
  );
  const projectedStockQty =
    input.warehouseOnHandQty + completedUnreceivedQty + remainingProductionQty;

  return {
    orderedQty: input.orderedQty,
    effectiveCompletedQty,
    warehouseOnHandQty: input.warehouseOnHandQty,
    remainingProductionQty,
    unattributedWarehouseReceiptQty: 0,
    forecastHidden: false,
    completedUnreceivedQty,
    projectedStockQty,
  };
}

export type MaterialSettlementState =
  | "UNLINKED" // 누락된 정산 연결 (확정 배분 0건)
  | "PARTIAL_SETTLED" // 부분 정산 (확정 배분 수량 < 기준 입고/발주 수량)
  | "UNPAID" // 정산 근거 확인됨, 아직 미지급(마감 미확정)
  | "PAID_CLOSED"; // 정산 근거 확인 및 마감 확정(지급 확정)

export interface MaterialAllocationTraceInput {
  allocationId: string;
  poLineId: string;
  yearMonth: string;
  status: "AUTO" | "PROPOSED" | "CONFIRMED" | "REJECTED";
  poUnitQty: number;
  allocatedSupplyAmount: bigint;
  periodClosed: boolean;
  invoiceVerified: boolean;
}

export interface MaterialPoSettlementSummary {
  poLineId: string;
  orderedQty: number;
  receivedNetQty: number;
  settledQty: number;
  settledSupplyAmount: bigint;
  pendingProposalCount: number;
  settlementState: MaterialSettlementState;
}

/**
 * TRACE-02: 수량과 금액 분리.
 * - 동일 allocationId는 1회만 집계하여 한 전표가 중복 합산되지 않게 한다.
 * - 부분 정산·미지급·연결 누락 상태가 어떻게 바뀌어도 orderedQty·receivedNetQty는 변하지 않는다.
 */
export function summarizeMaterialPoSettlement(params: {
  poLineId: string;
  orderedQty: number;
  receivedNetQty: number;
  allocations: MaterialAllocationTraceInput[];
}): MaterialPoSettlementSummary {
  const seenAllocIds = new Set<string>();
  let settledQty = 0;
  let settledSupplyAmount = 0n;
  let pendingProposalCount = 0;
  let allPeriodsClosed = true;
  let confirmedCount = 0;

  for (const a of params.allocations) {
    if (a.poLineId !== params.poLineId) continue;
    if (seenAllocIds.has(a.allocationId)) continue;
    seenAllocIds.add(a.allocationId);

    if (a.status === "PROPOSED") {
      pendingProposalCount += 1;
      continue;
    }
    if (a.status !== "AUTO" && a.status !== "CONFIRMED") {
      continue;
    }

    confirmedCount += 1;
    settledQty = Number((settledQty + a.poUnitQty).toFixed(3));
    settledSupplyAmount += a.allocatedSupplyAmount;
    if (!a.periodClosed) {
      allPeriodsClosed = false;
    }
  }

  const targetBasisQty =
    params.receivedNetQty > 0 ? params.receivedNetQty : params.orderedQty;

  let settlementState: MaterialSettlementState;
  if (confirmedCount === 0) {
    settlementState = "UNLINKED";
  } else if (targetBasisQty > 0 && settledQty + 0.0005 < targetBasisQty) {
    settlementState = "PARTIAL_SETTLED";
  } else if (!allPeriodsClosed) {
    settlementState = "UNPAID";
  } else {
    settlementState = "PAID_CLOSED";
  }

  return {
    poLineId: params.poLineId,
    orderedQty: params.orderedQty,
    receivedNetQty: params.receivedNetQty,
    settledQty,
    settledSupplyAmount,
    pendingProposalCount,
    settlementState,
  };
}
