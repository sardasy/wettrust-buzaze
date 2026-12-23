/**
 * WP-09 2차: 실제 회수 진행 추적 순수 도메인 규칙
 *
 * 핵심 불변 원칙:
 * 1. 반품 차감 전 출하량(shippedQty)과 고객 확인 회수 대상량(confirmedTargetQty)을 구분한다.
 *    수기 반품은 참조/근거만 기록하며 절대 자동 차감하지 않는다.
 *    고객 확인 전에는 confirmedTargetQty === null (미확정).
 * 2. 유효 회수 입고 누계(effectiveRecoveredQty)는 원출하가 검증되고 예외가 아닌 입고 확인 기록만 집계한다.
 *    예외 입고(isException=true: 원출하 미확인/불일치, 대상량 초과 등)는 exceptionReceiptQty로 별도 분리하여
 *    유효 회수나 전량 회수(fullyRecovered) 판정에 포함하지 않는다 (P1-1).
 * 3. 대상량이 확정된 고객은 단위별로 `unrecoveredQty = max(0, confirmedTargetQty - effectiveRecoveredQty)`를 계산한다.
 * 4. 연락처 미등록 거래처는 contactStatus = "UNREGISTERED", contactable = false로 유지한다.
 */

export const ACTUAL_RECALL_CASE_STATUSES = ["OPEN", "IN_PROGRESS", "CLOSED"] as const;
export type ActualRecallCaseStatus = (typeof ACTUAL_RECALL_CASE_STATUSES)[number];

export const CUSTOMER_PROGRESS_STATUSES = [
  "WAITING_CONTACT",
  "CONTACTING",
  "RECOVERING",
  "COMPLETED",
] as const;
export type CustomerProgressStatus = (typeof CUSTOMER_PROGRESS_STATUSES)[number];

export const CUSTOMER_PROGRESS_LABELS: Record<CustomerProgressStatus, string> = {
  WAITING_CONTACT: "연락 대기",
  CONTACTING: "연락·확인 중",
  RECOVERING: "회수 진행",
  COMPLETED: "처리 완료",
};

export function isCustomerProgressStatus(v: string): v is CustomerProgressStatus {
  return (CUSTOMER_PROGRESS_STATUSES as readonly string[]).includes(v);
}

export const ACTUAL_RECALL_EVENT_TYPES = [
  "CONTACT_ATTEMPT",
  "CONTACT_FAILED",
  "CONTACT_CONFIRMED",
  "QTY_CONFIRMED",
  "MANUAL_RETURN_NOTED",
  "UNRECOVERABLE_NOTED",
  "STATUS_CHANGE",
  "CASE_CLOSED",
] as const;
export type ActualRecallEventType = (typeof ACTUAL_RECALL_EVENT_TYPES)[number];

export function isActualRecallEventType(v: string): v is ActualRecallEventType {
  return (ACTUAL_RECALL_EVENT_TYPES as readonly string[]).includes(v);
}

export interface ActualRecallReceiptInput {
  id: string;
  customerTargetId: string | null;
  qty: number;
  unit: string;
  isException: boolean;
  correctionOfId?: string | null;
}

export interface ActualRecallCustomerInput {
  id: string;
  customerCode: string | null;
  customerName: string;
  unit: string;
  shippedQty: number;
  confirmedTargetQty: number | null;
  manualReturnRef: string | null;
  manualReturnQtyNote: string | null;
  contactable: boolean;
  contactStatus: string;
  progressStatus: string;
  active: boolean;
}

export interface ActualRecallCustomerMetrics {
  customerId: string;
  customerCode: string | null;
  customerName: string;
  unit: string;
  shippedQty: number;
  confirmedTargetQty: number | null;
  targetQtyConfirmed: boolean;
  effectiveRecoveredQty: number;
  exceptionReceiptQty: number;
  unrecoveredQty: number | null;
  overRecoveredQty: number;
  exceptionReceiptCount: number;
  fullyRecovered: boolean;
}

export interface ActualRecallUnitSummary {
  unit: string;
  totalShippedQty: number;
  confirmedTargetCustomerCount: number;
  unconfirmedTargetCustomerCount: number;
  confirmedTargetQty: number;
  effectiveRecoveredQty: number;
  exceptionReceiptQty: number;
  unrecoveredQty: number;
  overRecoveredQty: number;
  exceptionReceiptCount: number;
}

export interface ActualRecallCaseSummary {
  customerMetrics: ActualRecallCustomerMetrics[];
  unitSummaries: ActualRecallUnitSummary[];
  activeCustomerCount: number;
  confirmedTargetCustomerCount: number;
  unconfirmedTargetCustomerCount: number;
  unregisteredContactCount: number;
  exceptionReceiptCount: number;
  fullyRecovered: boolean;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function computeActualRecallSummary(
  customers: ActualRecallCustomerInput[],
  receipts: ActualRecallReceiptInput[]
): ActualRecallCaseSummary {
  const activeCustomers = customers.filter((c) => c.active);
  const receiptById = new Map(receipts.map((r) => [r.id, r]));
  const isExceptionBucket = (r: ActualRecallReceiptInput): boolean => {
    if (r.correctionOfId) {
      const orig = receiptById.get(r.correctionOfId);
      if (orig) return orig.isException;
    }
    return r.isException;
  };
  const receiptsByCustomer = new Map<string, ActualRecallReceiptInput[]>();
  const orphanReceipts: ActualRecallReceiptInput[] = [];

  for (const r of receipts) {
    if (r.customerTargetId) {
      const list = receiptsByCustomer.get(r.customerTargetId) ?? [];
      list.push(r);
      receiptsByCustomer.set(r.customerTargetId, list);
    } else {
      orphanReceipts.push(r);
    }
  }

  const customerMetrics: ActualRecallCustomerMetrics[] = activeCustomers.map((c) => {
    const cReceipts = (receiptsByCustomer.get(c.id) ?? []).filter(
      (r) => r.unit.trim().toUpperCase() === c.unit.trim().toUpperCase()
    );
    // P1-1 & 역분개 정합성: 예외 입고 및 예외 입고의 역분개는 exceptionReceiptQty로, 정상 입고 및 그 역분개는 effectiveRecoveredQty로 분류
    const validReceipts = cReceipts.filter((r) => !isExceptionBucket(r));
    const exceptionReceipts = cReceipts.filter((r) => isExceptionBucket(r));

    const effectiveRecoveredQty = round3(validReceipts.reduce((s, r) => s + r.qty, 0));
    const exceptionReceiptQty = round3(exceptionReceipts.reduce((s, r) => s + r.qty, 0));
    const exceptionReceiptCount = exceptionReceipts.filter((r) => r.qty > 0).length;
    const confirmed = c.confirmedTargetQty !== null && Number.isFinite(c.confirmedTargetQty);
    const unrecoveredQty = confirmed
      ? round3(Math.max(0, (c.confirmedTargetQty as number) - effectiveRecoveredQty))
      : null;
    const overRecoveredQty = confirmed
      ? round3(Math.max(0, effectiveRecoveredQty - (c.confirmedTargetQty as number)))
      : 0;
    const fullyRecovered = confirmed && unrecoveredQty === 0;

    return {
      customerId: c.id,
      customerCode: c.customerCode,
      customerName: c.customerName,
      unit: c.unit,
      shippedQty: round3(c.shippedQty),
      confirmedTargetQty: confirmed ? round3(c.confirmedTargetQty as number) : null,
      targetQtyConfirmed: confirmed,
      effectiveRecoveredQty,
      exceptionReceiptQty,
      unrecoveredQty,
      overRecoveredQty,
      exceptionReceiptCount,
      fullyRecovered,
    };
  });

  const byUnit = new Map<string, ActualRecallUnitSummary>();
  for (const m of customerMetrics) {
    const unit = m.unit.trim().toUpperCase() || "EA";
    const cur = byUnit.get(unit) ?? {
      unit,
      totalShippedQty: 0,
      confirmedTargetCustomerCount: 0,
      unconfirmedTargetCustomerCount: 0,
      confirmedTargetQty: 0,
      effectiveRecoveredQty: 0,
      exceptionReceiptQty: 0,
      unrecoveredQty: 0,
      overRecoveredQty: 0,
      exceptionReceiptCount: 0,
    };
    cur.totalShippedQty = round3(cur.totalShippedQty + m.shippedQty);
    if (m.targetQtyConfirmed) {
      cur.confirmedTargetCustomerCount += 1;
      cur.confirmedTargetQty = round3(cur.confirmedTargetQty + (m.confirmedTargetQty ?? 0));
      cur.unrecoveredQty = round3(cur.unrecoveredQty + (m.unrecoveredQty ?? 0));
      cur.overRecoveredQty = round3(cur.overRecoveredQty + m.overRecoveredQty);
    } else {
      cur.unconfirmedTargetCustomerCount += 1;
    }
    cur.effectiveRecoveredQty = round3(cur.effectiveRecoveredQty + m.effectiveRecoveredQty);
    cur.exceptionReceiptQty = round3(cur.exceptionReceiptQty + m.exceptionReceiptQty);
    cur.exceptionReceiptCount += m.exceptionReceiptCount;
    byUnit.set(unit, cur);
  }

  for (const r of orphanReceipts) {
    const unit = r.unit.trim().toUpperCase() || "EA";
    const cur = byUnit.get(unit) ?? {
      unit,
      totalShippedQty: 0,
      confirmedTargetCustomerCount: 0,
      unconfirmedTargetCustomerCount: 0,
      confirmedTargetQty: 0,
      effectiveRecoveredQty: 0,
      exceptionReceiptQty: 0,
      unrecoveredQty: 0,
      overRecoveredQty: 0,
      exceptionReceiptCount: 0,
    };
    if (isExceptionBucket(r)) {
      cur.exceptionReceiptQty = round3(cur.exceptionReceiptQty + r.qty);
      if (r.qty > 0) cur.exceptionReceiptCount += 1;
    } else {
      cur.effectiveRecoveredQty = round3(cur.effectiveRecoveredQty + r.qty);
    }
    byUnit.set(unit, cur);
  }

  const unitSummaries = [...byUnit.values()].sort((a, b) => a.unit.localeCompare(b.unit));
  const confirmedTargetCustomerCount = customerMetrics.filter((m) => m.targetQtyConfirmed).length;
  const unconfirmedTargetCustomerCount = customerMetrics.length - confirmedTargetCustomerCount;
  const unregisteredContactCount = activeCustomers.filter(
    (c) => !c.contactable || c.contactStatus === "UNREGISTERED"
  ).length;
  const exceptionReceiptCount = receipts.filter((r) => r.isException).length;

  const fullyRecovered =
    customerMetrics.length > 0 &&
    unconfirmedTargetCustomerCount === 0 &&
    customerMetrics.every((m) => m.fullyRecovered);

  return {
    customerMetrics,
    unitSummaries,
    activeCustomerCount: activeCustomers.length,
    confirmedTargetCustomerCount,
    unconfirmedTargetCustomerCount,
    unregisteredContactCount,
    exceptionReceiptCount,
    fullyRecovered,
  };
}

export function evaluateReceiptException(params: {
  qty: number;
  priorRecoveredQty: number;
  confirmedTargetQty: number | null;
  hasSourceShipmentLine: boolean;
  sourceShipmentMismatchReason?: string | null;
  isCorrection: boolean;
  originalIsException?: boolean;
}): { isException: boolean; exceptionReason: string | null } {
  if (params.isCorrection || params.qty < 0) {
    return params.originalIsException
      ? { isException: true, exceptionReason: "예외 입고 정정 역분개" }
      : { isException: false, exceptionReason: null };
  }
  const reasons: string[] = [];
  if (!params.hasSourceShipmentLine) {
    reasons.push(params.sourceShipmentMismatchReason || "원출하 행 미확인 입고");
  }
  if (
    params.confirmedTargetQty !== null &&
    round3(params.priorRecoveredQty + params.qty) > round3(params.confirmedTargetQty)
  ) {
    reasons.push(
      `회수 대상량(${params.confirmedTargetQty}) 초과 입고(누계 ${round3(
        params.priorRecoveredQty + params.qty
      )})`
    );
  }
  return {
    isException: reasons.length > 0,
    exceptionReason: reasons.length > 0 ? reasons.join(" · ") : null,
  };
}
