import type {
  OrderComparisonResult,
  OrderFieldDiff,
  OrderIntakeQueueStatus,
  ParsedOrderSnapshot,
  QueueClassificationResult,
  SpfDkimStatus,
} from "./types";

export const QUEUE_STATUS_LABELS: Record<OrderIntakeQueueStatus, string> = {
  READY_TO_ACCEPT: "접수 가능",
  NEEDS_PARSE_REVIEW: "파싱 확인 필요",
  NEEDS_BODY_REVIEW: "본문 확인 필요",
  NEEDS_CHANGE_CONFIRM: "변경·취소 확인",
  NEEDS_PRODUCTION_ADJUST: "생산발주 조정 필요",
  ACCEPTED: "접수 완료",
  DUPLICATE_LINKED: "중복 연결",
  CHANGE_CONFIRMED: "변경·취소 확인 완료",
  EXCLUDED: "제외",
};

export const TERMINAL_QUEUE_STATUSES: ReadonlySet<OrderIntakeQueueStatus> = new Set([
  "ACCEPTED",
  "DUPLICATE_LINKED",
  "CHANGE_CONFIRMED",
  "EXCLUDED",
]);

/** Allowed queue status transitions (P-7) */
export const ALLOWED_QUEUE_TRANSITIONS: Record<OrderIntakeQueueStatus, ReadonlySet<OrderIntakeQueueStatus>> = {
  READY_TO_ACCEPT: new Set(["ACCEPTED", "DUPLICATE_LINKED", "EXCLUDED", "NEEDS_CHANGE_CONFIRM"]),
  NEEDS_PARSE_REVIEW: new Set(["READY_TO_ACCEPT", "ACCEPTED", "DUPLICATE_LINKED", "EXCLUDED", "NEEDS_CHANGE_CONFIRM"]),
  NEEDS_BODY_REVIEW: new Set(["CHANGE_CONFIRMED", "DUPLICATE_LINKED", "EXCLUDED", "NEEDS_PRODUCTION_ADJUST"]),
  NEEDS_CHANGE_CONFIRM: new Set(["CHANGE_CONFIRMED", "DUPLICATE_LINKED", "EXCLUDED", "NEEDS_PRODUCTION_ADJUST"]),
  NEEDS_PRODUCTION_ADJUST: new Set(["CHANGE_CONFIRMED"]),
  ACCEPTED: new Set(),
  DUPLICATE_LINKED: new Set(),
  CHANGE_CONFIRMED: new Set(),
  EXCLUDED: new Set(),
};

/** 이 상태의 항목이 연결된 주문은 생산발주로 전환할 수 없다 (ADR-003). */
export const OPEN_ORDER_CHANGE_STATUSES: OrderIntakeQueueStatus[] = [
  "NEEDS_CHANGE_CONFIRM",
  "NEEDS_BODY_REVIEW",
  "NEEDS_PRODUCTION_ADJUST",
];

export function canTransitionQueueStatus(
  from: OrderIntakeQueueStatus,
  to: OrderIntakeQueueStatus
): boolean {
  return ALLOWED_QUEUE_TRANSITIONS[from]?.has(to) ?? false;
}

export function normalizeBusinessNo(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.replace(/\D/g, "");
}

export function normalizeOrderNo(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.trim().replace(/\s+/g, "").toUpperCase();
}

export function normalizeCustomerName(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/주식회사|\(주\)|㈜|\(유\)|유한회사/gi, "")
    .replace(/[^a-zA-Z0-9가-힣]/g, "")
    .toLowerCase();
}

/**
 * Customer identity key (P-6, AC-13).
 * Priority: businessNo (10 digits) > ecountCustomerCode > normalized customer name.
 */
export function buildCustomerKey(input: {
  businessNo?: string | null;
  ecountCustomerCode?: string | null;
  customerName?: string | null;
}): string {
  const biz = normalizeBusinessNo(input.businessNo);
  if (biz.length === 10) return `BIZ:${biz}`;
  const ec = (input.ecountCustomerCode ?? "").trim().toUpperCase();
  if (ec) return `EC:${ec}`;
  const name = normalizeCustomerName(input.customerName);
  if (name) return `NAME:${name}`;
  return "UNKNOWN";
}

/**
 * Classify parsed order readiness (P-5, R-2, R-8).
 * Any partial parse, split delivery, month-only due date, unmatched item,
 * missing/review EA quantity, missing required header, or SPF/DKIM failure
 * forces NEEDS_PARSE_REVIEW.
 */
export function classifyParsedQueueStatus(
  snapshot: ParsedOrderSnapshot,
  opts?: { spfDkimStatus?: SpfDkimStatus }
): QueueClassificationResult {
  const reasons: string[] = [];

  if (opts?.spfDkimStatus === "FAIL") {
    reasons.push("발신자 SPF/DKIM 검증 실패 — 위조 메일 여부를 확인하세요.");
  }
  if (snapshot.ocrUsed) {
    reasons.push("스캔 PDF OCR 자동 추출 — 원본 PDF와 품목·수량·납기를 대조한 뒤 확정하세요.");
  }
  if (snapshot.partialParseBlocked) {
    reasons.push("표 일부만 읽혔을 수 있습니다(합계 행 이후 추가 행 감지). PDF 원본을 확인하세요.");
  }
  if (snapshot.hasSplitDelivery) {
    reasons.push(
      `분할 납기 감지(${snapshot.dueDateRaw || "2개 이상 납기 표현"}) — 1차 범위에서는 자동 접수 불가, 원문 확인 후 처리하세요.`
    );
  }
  if (snapshot.hasMonthOnlyDue) {
    reasons.push("납기일이 월 단위로만 표기되어 말일로 임시 추정되었습니다. 실제 납기일을 확정하세요.");
  }
  if (!snapshot.orderNo.trim()) {
    reasons.push("주문번호가 누락되었습니다.");
  }
  if (!snapshot.customerName.trim()) {
    reasons.push("고객사명이 누락되었습니다.");
  }
  if (!snapshot.dueDate.trim()) {
    reasons.push("납기일이 누락되었습니다.");
  }
  if (!snapshot.lines || snapshot.lines.length === 0) {
    reasons.push("파싱된 품목 행이 없습니다.");
  } else {
    const unmatched = snapshot.lines.filter((l) => !l.matched || !l.finishedItemCode.trim());
    if (unmatched.length > 0) {
      reasons.push(`완제품 품번 미매칭 ${unmatched.length}행이 있습니다.`);
    }
    const qtyReview = snapshot.lines.filter((l) => l.needsQtyReview || l.ea === null || l.ea <= 0);
    if (qtyReview.length > 0) {
      reasons.push(`EA 수량 확인 필요 ${qtyReview.length}행이 있습니다.`);
    }
  }

  return {
    status: reasons.length === 0 ? "READY_TO_ACCEPT" : "NEEDS_PARSE_REVIEW",
    blockingReasons: reasons,
  };
}

function diffTwoSnapshots(
  incoming: ParsedOrderSnapshot,
  baseline: ParsedOrderSnapshot
): OrderFieldDiff[] {
  const diffs: OrderFieldDiff[] = [];

  if ((incoming.dueDate || "") !== (baseline.dueDate || "")) {
    diffs.push({
      field: "dueDate",
      label: "납기일",
      existingValue: baseline.dueDate || "(없음)",
      incomingValue: incoming.dueDate || "(없음)",
    });
  }

  if ((incoming.deliveryLocation || "").trim() !== (baseline.deliveryLocation || "").trim()) {
    diffs.push({
      field: "deliveryLocation",
      label: "납품처",
      existingValue: baseline.deliveryLocation || "(없음)",
      incomingValue: incoming.deliveryLocation || "(없음)",
    });
  }

  const maxLen = Math.max(incoming.lines.length, baseline.lines.length);
  for (let i = 0; i < maxLen; i++) {
    const inc = incoming.lines[i];
    const base = baseline.lines[i];
    const ln = inc?.lineNo ?? base?.lineNo ?? i + 1;
    if (!base && inc) {
      diffs.push({
        field: `line[${ln}]`,
        label: `${ln}행 추가`,
        existingValue: "(없음)",
        incomingValue: `${inc.rawName} (${inc.ea ?? "-"} EA)`,
      });
      continue;
    }
    if (base && !inc) {
      diffs.push({
        field: `line[${ln}]`,
        label: `${ln}행 삭제`,
        existingValue: `${base.rawName} (${base.ea ?? "-"} EA)`,
        incomingValue: "(없음)",
      });
      continue;
    }
    if (inc && base) {
      if ((inc.finishedItemCode || inc.rawName) !== (base.finishedItemCode || base.rawName)) {
        diffs.push({
          field: `line[${ln}].item`,
          label: `${ln}행 품목`,
          existingValue: base.finishedItemCode || base.rawName,
          incomingValue: inc.finishedItemCode || inc.rawName,
        });
      }
      if ((inc.ea ?? null) !== (base.ea ?? null)) {
        diffs.push({
          field: `line[${ln}].ea`,
          label: `${ln}행 EA 수량`,
          existingValue: base.ea !== null ? `${base.ea} EA` : "(미확정)",
          incomingValue: inc.ea !== null ? `${inc.ea} EA` : "(미확정)",
        });
      }
      if ((inc.pcs ?? null) !== (base.pcs ?? null)) {
        diffs.push({
          field: `line[${ln}].pcs`,
          label: `${ln}행 PCS 수량`,
          existingValue: base.pcs !== null ? `${base.pcs} PCS` : "(없음)",
          incomingValue: inc.pcs !== null ? `${inc.pcs} PCS` : "(없음)",
        });
      }
    }
  }

  return diffs;
}

/**
 * R-1: Compare incoming parsed snapshot against existing ORIGINAL parsed snapshot
 * to determine IDENTICAL vs CHANGED (independent of manual MASTER edits),
 * while also computing diff against the current confirmed order for UI visibility.
 */
export function compareParsedSnapshots(
  incoming: ParsedOrderSnapshot,
  existingOriginal: ParsedOrderSnapshot,
  existingConfirmed?: ParsedOrderSnapshot | null
): OrderComparisonResult {
  const originalDiffs = diffTwoSnapshots(incoming, existingOriginal);
  const confirmedDiffs = existingConfirmed ? diffTwoSnapshots(incoming, existingConfirmed) : originalDiffs;
  return {
    relation: originalDiffs.length === 0 ? "IDENTICAL" : "CHANGED",
    originalDiffs,
    confirmedDiffs,
  };
}

const ALLOWED_BOARD_HOST_LABELS = new Set(["ecount", "ecounterp"]);

/** R-8: Only allow official ECOUNT domains for board notification links (no outbound HTTP call). */
export function isAllowedBoardLinkUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const parts = u.hostname.toLowerCase().split(".").filter(Boolean);
    if (parts.length < 2) return false;
    return parts[parts.length - 1] === "com" && ALLOWED_BOARD_HOST_LABELS.has(parts[parts.length - 2]);
  } catch {
    return false;
  }
}
