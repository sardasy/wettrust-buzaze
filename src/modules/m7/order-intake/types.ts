export type OrderIntakeSourceType = "DIRECT_UPLOAD" | "MAIL_PDF" | "MAIL_BODY" | "BOARD_LINK";

export type OrderIntakeQueueStatus =
  | "READY_TO_ACCEPT"
  | "NEEDS_PARSE_REVIEW"
  | "NEEDS_BODY_REVIEW"
  | "NEEDS_CHANGE_CONFIRM"
  | "NEEDS_PRODUCTION_ADJUST"
  | "ACCEPTED"
  | "DUPLICATE_LINKED"
  | "CHANGE_CONFIRMED"
  | "EXCLUDED";

export type SpfDkimStatus = "PASS" | "WARN" | "FAIL" | "NOT_APPLICABLE";

export interface ParsedOrderLineSnapshot {
  lineNo: number;
  rawName: string;
  spec: string;
  pcs: number | null;
  ea: number | null;
  ct: number | null;
  needsQtyReview: boolean;
  qtyWarning: string | null;
  finishedItemCode: string;
  matched: boolean;
  matchReason: string;
}

export interface ParsedOrderSnapshot {
  orderNo: string;
  customerName: string;
  businessNo: string;
  ecountCustomerCode?: string;
  orderDate: string;
  dueDate: string;
  dueDateRaw?: string;
  hasSplitDelivery?: boolean;
  hasMonthOnlyDue?: boolean;
  partialParseBlocked?: boolean;
  ocrUsed?: boolean;
  deliveryLocation: string;
  note: string;
  lines: ParsedOrderLineSnapshot[];
}

export interface OrderFieldDiff {
  field: string;
  label: string;
  existingValue: string;
  incomingValue: string;
}

export interface OrderComparisonResult {
  relation: "IDENTICAL" | "CHANGED";
  /** Diff between incoming parsed snapshot and existing original parsed snapshot (R-1 duplicate criterion) */
  originalDiffs: OrderFieldDiff[];
  /** Diff between incoming parsed snapshot and existing confirmed order values (displayed to MASTER) */
  confirmedDiffs: OrderFieldDiff[];
}

/** 변경·취소 요청 처리 방법 (ADR-003) */
export type OrderChangeAction = "APPLY" | "CANCEL_ORDER" | "REJECT" | "PRODUCTION_ADJUSTED";

export interface QueueClassificationResult {
  status: "READY_TO_ACCEPT" | "NEEDS_PARSE_REVIEW";
  blockingReasons: string[];
}
