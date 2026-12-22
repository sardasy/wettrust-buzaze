/**
 * WP-09: 통합 품질사건 규칙 (WP-08A UnreleasedShipmentIncident 모델과 통합)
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
