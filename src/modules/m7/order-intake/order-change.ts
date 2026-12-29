import type { ParsedOrderLineSnapshot, ParsedOrderSnapshot, SpfDkimStatus } from "./types";
import { normalizeOrderNo } from "./rules";

export interface OrderLineValues {
  lineNo: number;
  rawName: string;
  spec: string | null;
  pcsQty: number | null;
  eaQty: number | null;
  ctQty: number | null;
  needsQtyReview: boolean;
  qtyWarning: string | null;
  finishedItemCode: string | null;
  matched: boolean;
  matchReason: string | null;
}

export interface CurrentOrderValues {
  dueDate: string;
  deliveryLocation: string | null;
  lines: OrderLineValues[];
}

export interface OrderChangeLog {
  lineNo: number | null;
  field: string;
  beforeValue: string | null;
  afterValue: string | null;
}

export interface OrderChangePlan {
  dueDate: string;
  deliveryLocation: string | null;
  /** 적용 후 주문에 남아야 하는 전체 품목 행 */
  lines: OrderLineValues[];
  removedLineNos: number[];
  logs: OrderChangeLog[];
}

const text = (v: string | null | undefined) => (v ?? "").trim();
const str = (v: number | string | null) => (v === null || v === "" ? null : String(v));

function toLineValues(l: ParsedOrderLineSnapshot): OrderLineValues {
  const code = text(l.finishedItemCode) || null;
  return {
    lineNo: l.lineNo,
    rawName: text(l.rawName) || `품목 ${l.lineNo}`,
    spec: text(l.spec) || null,
    pcsQty: l.pcs,
    eaQty: l.ea,
    ctQty: l.ct,
    needsQtyReview: l.needsQtyReview || l.ea === null || l.ea <= 0,
    qtyWarning: l.qtyWarning,
    finishedItemCode: code,
    matched: Boolean(l.matched && code),
    matchReason: l.matchReason || null,
  };
}

function sameLine(a: ParsedOrderLineSnapshot, b: ParsedOrderLineSnapshot): boolean {
  return (
    text(a.rawName) === text(b.rawName) &&
    text(a.spec) === text(b.spec) &&
    text(a.finishedItemCode) === text(b.finishedItemCode)
  );
}

/**
 * 3-way 병합 (ADR-003): 새 발주서(incoming)가 기준 발주서(baseline)와 달라진 값만 현재 주문(current)에 반영한다.
 * 담당자가 고친 품번·수량은 고객이 그 값을 바꾸지 않은 한 유지한다.
 */
export function planOrderChange(
  incoming: ParsedOrderSnapshot,
  baseline: ParsedOrderSnapshot,
  current: CurrentOrderValues
): OrderChangePlan {
  const logs: OrderChangeLog[] = [];
  const log = (lineNo: number | null, field: string, before: number | string | null, after: number | string | null) => {
    if (str(before) !== str(after)) logs.push({ lineNo, field, beforeValue: str(before), afterValue: str(after) });
  };

  const dueDate = incoming.dueDate !== baseline.dueDate ? incoming.dueDate : current.dueDate;
  const deliveryLocation =
    text(incoming.deliveryLocation) !== text(baseline.deliveryLocation)
      ? text(incoming.deliveryLocation) || null
      : current.deliveryLocation;
  log(null, "dueDate", current.dueDate, dueDate);
  log(null, "deliveryLocation", current.deliveryLocation, deliveryLocation);

  const baseByNo = new Map(baseline.lines.map((l) => [l.lineNo, l]));
  const curByNo = new Map(current.lines.map((l) => [l.lineNo, l]));
  const incomingNos = new Set(incoming.lines.map((l) => l.lineNo));
  const lines: OrderLineValues[] = [];

  for (const inc of incoming.lines) {
    const base = baseByNo.get(inc.lineNo);
    const cur = curByNo.get(inc.lineNo);
    if (!cur || !base || !sameLine(inc, base)) {
      const next = toLineValues(inc);
      log(inc.lineNo, cur ? "finishedItemCode" : "line", cur ? cur.finishedItemCode : null, cur ? next.finishedItemCode : `${next.rawName} ${next.eaQty ?? "-"} EA`);
      if (cur) {
        log(inc.lineNo, "rawName", cur.rawName, next.rawName);
        log(inc.lineNo, "spec", cur.spec, next.spec);
        log(inc.lineNo, "eaQty", cur.eaQty, next.eaQty);
        log(inc.lineNo, "pcsQty", cur.pcsQty, next.pcsQty);
        log(inc.lineNo, "ctQty", cur.ctQty, next.ctQty);
      }
      lines.push(next);
      continue;
    }

    const next: OrderLineValues = { ...cur };
    const eaChanged = inc.ea !== base.ea;
    if (eaChanged) {
      next.eaQty = inc.ea;
      next.needsQtyReview = inc.needsQtyReview || inc.ea === null || inc.ea <= 0;
      next.qtyWarning = next.needsQtyReview ? (inc.qtyWarning ?? "EA 수량 확인 필요") : null;
    }
    if (inc.pcs !== base.pcs) next.pcsQty = inc.pcs;
    if (inc.ct !== base.ct) next.ctQty = inc.ct;
    // PCS·CT만 바뀌면 기존 EA가 맞는지 알 수 없다. EA로 환산하지 않고 담당자 확인으로 돌린다.
    if (!eaChanged && (inc.pcs !== base.pcs || inc.ct !== base.ct)) {
      next.needsQtyReview = true;
      next.qtyWarning = "발주서의 PCS·CT만 변경됨 — EA 수량 확인 필요";
    }
    log(inc.lineNo, "eaQty", cur.eaQty, next.eaQty);
    log(inc.lineNo, "pcsQty", cur.pcsQty, next.pcsQty);
    log(inc.lineNo, "ctQty", cur.ctQty, next.ctQty);
    lines.push(next);
  }

  const removedLineNos: number[] = [];
  for (const cur of current.lines) {
    if (incomingNos.has(cur.lineNo)) continue;
    removedLineNos.push(cur.lineNo);
    log(cur.lineNo, "line", `${cur.rawName} ${cur.eaQty ?? "-"} EA`, null);
  }

  return { dueDate, deliveryLocation, lines, removedLineNos, logs };
}

/** 값이 불완전해 주문에 적용하면 안 되는 발주서의 사유 목록 */
export function orderChangeBlockers(snapshot: ParsedOrderSnapshot, spfDkimStatus: SpfDkimStatus): string[] {
  const reasons: string[] = [];
  if (spfDkimStatus === "FAIL") reasons.push("발신자 SPF/DKIM 검증 실패");
  if (snapshot.partialParseBlocked) reasons.push("표 일부만 읽힘");
  if (snapshot.hasSplitDelivery) reasons.push("분할 납기");
  if (snapshot.hasMonthOnlyDue) reasons.push("월 단위 납기");
  if (!text(snapshot.dueDate)) reasons.push("납기일 누락");
  if (!snapshot.lines || snapshot.lines.length === 0) reasons.push("품목 행 없음");
  else if (new Set(snapshot.lines.map((l) => l.lineNo)).size !== snapshot.lines.length) reasons.push("품목 행 번호 중복");
  return reasons;
}

/** 메일 제목·본문에서 주문번호일 수 있는 토큰을 뽑는다. 실제 주문과 정확히 일치하는지는 호출자가 확인한다. */
export function extractOrderNoCandidates(source: string): string[] {
  const tokens = source.match(/[A-Za-z0-9][A-Za-z0-9_/-]{3,}/g) ?? [];
  return [...new Set(tokens.filter((t) => /\d/.test(t)).map((t) => normalizeOrderNo(t.replace(/[-_/]+$/, ""))))].slice(0, 200);
}
