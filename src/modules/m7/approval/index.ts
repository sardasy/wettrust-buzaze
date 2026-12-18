// approval: 누가 승인할 수 있는지, 승인 기록, 월 1회 검토. 대상은 subjectType + subjectId로만 받습니다(bom을 모름).
import { kstDate, kstMonth } from "../shared/time";

export interface ApproverAssignment {
  scope: string; // "M7"
  approverId: string;
  deputyId: string | null;
  reviewerId: string | null; // 월 검토자(가정 A2: 대표)
  validFrom: Date;
  validTo: Date | null;
}

/**
 * 결정 종류. 설계의 APPROVED·REJECTED에 더해, 월 검토에 올려야 하는
 * 승인 후 취소(CANCELLED)와 막힌 자기 승인 시도(BLOCKED_SELF)를 같은 표에 남깁니다(구현 변경 I-4).
 */
export type Decision = "APPROVED" | "REJECTED" | "CANCELLED" | "BLOCKED_SELF" | "APPLIED" | "VENDOR_SELECTED";

export interface ApprovalRecord {
  id: string;
  subjectType: string;
  subjectId: string;
  requestedBy: string;
  decidedBy: string;
  decision: Decision;
  asDeputy: boolean;
  comment: string | null;
  decidedAt: Date;
}

export type AuthResult =
  | { ok: true; asDeputy: boolean }
  | { ok: false; code: "NO_ASSIGNMENT" | "NOT_APPROVER" | "SELF_APPROVAL" | "NO_DEPUTY"; message: string };

export function activeAssignment(list: ApproverAssignment[], scope: string, at: Date): ApproverAssignment | undefined {
  return list.find((a) => a.scope === scope && a.validFrom <= at && (!a.validTo || at < a.validTo));
}

/** FF-02: 작성자와 승인자는 다른 사람. 승인자 본인이 올린 것은 대리 승인자만. */
export function authorize(a: ApproverAssignment | undefined, requestedBy: string, actorId: string): AuthResult {
  if (!a) return { ok: false, code: "NO_ASSIGNMENT", message: "승인자가 지정되지 않았습니다" };
  const isApprover = actorId === a.approverId;
  const isDeputy = a.deputyId !== null && actorId === a.deputyId;
  if (!isApprover && !isDeputy) return { ok: false, code: "NOT_APPROVER", message: "승인 권한이 없습니다" };
  if (actorId === requestedBy) {
    if (isApprover && !a.deputyId) return { ok: false, code: "NO_DEPUTY", message: "대리 승인자를 지정해야 승인할 수 있습니다" };
    return { ok: false, code: "SELF_APPROVAL", message: "직접 올린 건은 승인할 수 없습니다" };
  }
  return { ok: true, asDeputy: isDeputy && !isApprover };
}

/** 자기 승인 시도처럼 막힌 시도도 기록 대상인지. 권한이 아예 없는 사람의 시도는 기록하지 않습니다. */
export function isRecordableBlock(r: AuthResult): boolean {
  return !r.ok && (r.code === "SELF_APPROVAL" || r.code === "NO_DEPUTY");
}

export interface MonthlyReviewDraft {
  period: string; // YYYY-MM(KST)
  reviewerId: string;
  reviewerIsApprover: boolean; // 검토자 미지정 → 승인자가 검토(경고)
  items: { approvalRecordId: string; decision: Decision; subjectType: string; subjectId: string }[];
}

/** 매월 1일: 지난달 결정 기록을 모두 담은 검토 건(FF-08: 기록 수 = 항목 수). */
export function buildMonthlyReview(period: string, records: ApprovalRecord[], a: ApproverAssignment): MonthlyReviewDraft {
  const items = records
    .filter((r) => kstMonth(r.decidedAt) === period)
    .sort((x, y) => x.decidedAt.getTime() - y.decidedAt.getTime() || x.id.localeCompare(y.id))
    .map((r) => ({ approvalRecordId: r.id, decision: r.decision, subjectType: r.subjectType, subjectId: r.subjectId }));
  return {
    period,
    reviewerId: a.reviewerId ?? a.approverId,
    reviewerIsApprover: !a.reviewerId || a.reviewerId === a.approverId,
    items,
  };
}

/** 매월 10일까지 검토가 끝나지 않으면 경고. period는 검토 대상 월. */
export function isReviewOverdue(period: string, reviewedAt: Date | null, now: Date): boolean {
  if (reviewedAt) return false;
  const [y, m] = period.split("-").map((x) => parseInt(x, 10));
  const due = m === 12 ? `${y + 1}-01-10` : `${y}-${String(m + 1).padStart(2, "0")}-10`;
  return kstDate(now) > due;
}
