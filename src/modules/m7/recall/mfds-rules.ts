/**
 * WP-09 2차: 식약처 보고 근거 검토 · 스냅숏 버전 보존 · 제출 증빙 순수 규칙
 *
 * - 공식 양식 및 신고 기한은 가정하지 않는다 (QA·RA 확인 전에는 INTERNAL_REVIEW).
 * - 자료 확정(CONFIRMED)과 외부 제출 완료(MfdsSubmissionRecord 연결)는 별도 상태로 관리한다.
 */

export const MFDS_DETERMINATIONS = ["NEEDS_REVIEW", "REPORTABLE", "NOT_REPORTABLE"] as const;
export type MfdsDetermination = (typeof MFDS_DETERMINATIONS)[number];

export const MFDS_DETERMINATION_LABELS: Record<MfdsDetermination, string> = {
  NEEDS_REVIEW: "검토 필요",
  REPORTABLE: "신고 대상",
  NOT_REPORTABLE: "비대상",
};

export function isMfdsDetermination(v: string): v is MfdsDetermination {
  return (MFDS_DETERMINATIONS as readonly string[]).includes(v);
}

export const MFDS_REPORT_KINDS = [
  "INTERNAL_REVIEW",
  "INITIAL_SUBMISSION",
  "SUPPLEMENTAL",
] as const;
export type MfdsReportKind = (typeof MFDS_REPORT_KINDS)[number];

export const MFDS_REPORT_KIND_LABELS: Record<MfdsReportKind, string> = {
  INTERNAL_REVIEW: "내부 검토용 자료",
  INITIAL_SUBMISSION: "최초 제출용 확정본",
  SUPPLEMENTAL: "보완 제출용 확정본",
};

export function isMfdsReportKind(v: string): v is MfdsReportKind {
  return (MFDS_REPORT_KINDS as readonly string[]).includes(v);
}

export const MFDS_SCOPE_LIMITATIONS = [
  "1차 거래처 출하분까지 추적 (2차 유통 추적 불가)",
  "SCM 도입 이후 등록된 출하보고만 집계",
  "고객 반품은 수기 반품대장 참조(자동 차감 미적용)",
  "공식 양식·신고 기한은 QA·RA 확인 근거를 따름",
] as const;

export interface MfdsSnapshotPayload {
  schemaVersion: "wp09-mfds-v1";
  asOfAt: string;
  reportKind: MfdsReportKind;
  scopeLimitations: readonly string[];
  incident: {
    id: string;
    incidentCode: string;
    incidentType: string;
    manufacturerCode: string;
    itemCode: string;
    normalizedLotNo: string | null;
    occurredOn: string | null;
    description: string | null;
    gateStatus: string;
    investigationStatus: string;
    impactScopeSummary: string | null;
    investigationSummary: string | null;
    actionSummary: string | null;
    unresolvedDisposition: string | null;
  };
  marketRelease: {
    latestDecision: string | null;
    decidedAt: string | null;
    decidedByName: string | null;
    evidenceRefs: string[];
  };
  review: {
    determination: string;
    productCategory: string | null;
    formReference: string | null;
    dueDate: string | null;
    dueDateBasis: string | null;
    rationale: string | null;
    reviewedBy: string | null;
    reviewedAt: string | null;
  } | null;
  actualRecall: {
    id: string;
    recallNo: string;
    status: string;
    fullyRecovered: boolean;
    initiatedOn: string;
    scopeAsOfDate: string;
    unitSummaries: Array<{
      unit: string;
      totalShippedQty: number;
      confirmedTargetQty: number;
      effectiveRecoveredQty: number;
      unrecoveredQty: number;
      unconfirmedTargetCustomerCount: number;
    }>;
    customers: Array<{
      customerCode: string | null;
      customerName: string;
      unit: string;
      shippedQty: number;
      confirmedTargetQty: number | null;
      effectiveRecoveredQty: number;
      unrecoveredQty: number | null;
      manualReturnRef: string | null;
      manualReturnQtyNote: string | null;
      progressStatus: string;
      unrecoveredReason: string | null;
    }>;
  } | null;
  actionHistory: Array<{
    eventType: string;
    title: string;
    content: string;
    evidenceRef: string | null;
    recordedBy: string;
    recordedAt: string;
  }>;
}

export function buildMfdsSnapshotCanonicalString(payload: MfdsSnapshotPayload): string {
  return JSON.stringify(payload);
}
