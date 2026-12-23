/**
 * WP-09 1차·2차: 통합 품질사건 규칙 (WP-08A UnreleasedShipmentIncident 모델과 통합)
 *
 * - WP-08A 출하 게이트 해소 상태(`status`: OPEN/RESOLVED_PASS/ESCALATED_RECALL/RESOLVED_EXCEPTION)와
 *   WP-09 2차 조사·조치·종결 상태(`investigationStatus`)는 엄격히 분리한다.
 */

export const QUALITY_INCIDENT_TYPES = [
  "UNRELEASED_SHIPMENT",
  "QUALITY_DEFECT",
  "CUSTOMER_COMPLAINT",
  "HOLD_FOLLOWUP",
  "RECALL_TRIGGER",
] as const;

export type QualityIncidentType = (typeof QUALITY_INCIDENT_TYPES)[number];

export function isQualityIncidentType(v: string): v is QualityIncidentType {
  return (QUALITY_INCIDENT_TYPES as readonly string[]).includes(v);
}

export const QUALITY_INCIDENT_TYPE_LABELS: Record<QualityIncidentType, string> = {
  UNRELEASED_SHIPMENT: "무판정 출하",
  QUALITY_DEFECT: "품질 이상",
  CUSTOMER_COMPLAINT: "고객 불만",
  HOLD_FOLLOWUP: "보류(HOLD) 후속 조치",
  RECALL_TRIGGER: "회수 유발 사건",
};

export const INVESTIGATION_STATUSES = [
  "RECEIVED",
  "INVESTIGATING",
  "ACTION_IN_PROGRESS",
  "CLOSED",
  "REOPENED",
] as const;

export type InvestigationStatus = (typeof INVESTIGATION_STATUSES)[number];

export function isInvestigationStatus(v: string): v is InvestigationStatus {
  return (INVESTIGATION_STATUSES as readonly string[]).includes(v);
}

export const INVESTIGATION_STATUS_LABELS: Record<InvestigationStatus, string> = {
  RECEIVED: "접수",
  INVESTIGATING: "조사 중",
  ACTION_IN_PROGRESS: "조치 중",
  CLOSED: "종결",
  REOPENED: "재개",
};

export const QUALITY_INCIDENT_EVENT_TYPES = [
  "RECEIVED",
  "STATUS_CHANGE",
  "INVESTIGATION_NOTE",
  "MANUFACTURER_INQUIRY",
  "MANUFACTURER_REPLY",
  "CAPA_REQUEST",
  "CAPA_RESULT",
  "CLOSED",
  "REOPENED",
  "CORRECTION",
] as const;

export type QualityIncidentEventType = (typeof QUALITY_INCIDENT_EVENT_TYPES)[number];

export function isQualityIncidentEventType(v: string): v is QualityIncidentEventType {
  return (QUALITY_INCIDENT_EVENT_TYPES as readonly string[]).includes(v);
}

const ALLOWED_TRANSITIONS: Record<InvestigationStatus, readonly InvestigationStatus[]> = {
  RECEIVED: ["INVESTIGATING", "ACTION_IN_PROGRESS", "CLOSED"],
  INVESTIGATING: ["ACTION_IN_PROGRESS", "CLOSED"],
  ACTION_IN_PROGRESS: ["INVESTIGATING", "CLOSED"],
  CLOSED: ["REOPENED"],
  REOPENED: ["INVESTIGATING", "ACTION_IN_PROGRESS", "CLOSED"],
};

export function canTransitionInvestigationStatus(
  from: InvestigationStatus,
  to: InvestigationStatus
): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export interface IncidentClosureCheckInput {
  impactScopeSummary: string | null | undefined;
  investigationSummary: string | null | undefined;
  actionSummary: string | null | undefined;
  unresolvedDisposition: string | null | undefined;
  closureReason: string | null | undefined;
  openActualRecallCount: number;
}

export function validateIncidentClosure(input: IncidentClosureCheckInput): string[] {
  const missing: string[] = [];
  if (!input.impactScopeSummary?.trim()) {
    missing.push("영향 범위 또는 확인 한계");
  }
  if (!input.investigationSummary?.trim()) {
    missing.push("조사 결과");
  }
  if (!input.actionSummary?.trim()) {
    missing.push("조치 결과");
  }
  if (!input.unresolvedDisposition?.trim()) {
    missing.push("미완료 항목 처리 근거");
  }
  if (!input.closureReason?.trim()) {
    missing.push("종결 사유");
  }
  if (input.openActualRecallCount > 0 && !input.unresolvedDisposition?.trim()) {
    missing.push("진행 중인 실제 회수의 남은 수량 및 처리 근거");
  }
  return missing;
}
