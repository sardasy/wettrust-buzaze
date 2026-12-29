// consumption: 생산완료 → WT 사급재고 차감 전기, ECOUNT 차감 엑셀, 재고 대조, 월 회신 대사, 예외.
// SCM은 ECOUNT를 직접 고치지 않습니다. 엑셀을 만들고 사람이 올립니다(FF-19). 계산은 Decimal만(FF-23).
import { Decimal, dec, decStr } from "../shared/decimal";
import { sha256 } from "../shared/hash";
import { addDays, kstDate, previousMonth } from "../shared/time";
import { writeWorkbook, type Cell } from "../excel-io";
import { consumptionDelta, type RequirementSnapshot } from "../mrp";

export type PostingStatus = "PENDING_EXPORT" | "EXPORTED" | "CONFIRMED_IN_ECOUNT";

export interface ConsumptionPosting {
  id: string;
  completionId: string;
  requirementLineId: string;
  materialItemCode: string;
  warehouseCode: string;
  qty: Decimal; // 재고 단위, 역분개는 음수
  unit: string;
  postingDate: string; // 생산완료일
  status: PostingStatus;
  exportBatchId: string | null;
  /** 차감 엑셀을 만든 시각. 내보내기 전이거나 알 수 없으면 비웁니다. */
  exportedAt?: Date | null;
}

/** 한 완료에 대한 전기. WT 사급이면서 재고수량관리 대상인 줄만(FF-15). 차이가 0인 줄은 만들지 않습니다. */
export function postingsForCompletion(input: {
  snapshot: RequirementSnapshot;
  completion: { id: string; completedOn: string };
  prevCumulative: number;
  newCumulative: number;
  warehouseCode: string;
  newId: () => string;
}): ConsumptionPosting[] {
  const out: ConsumptionPosting[] = [];
  for (const l of input.snapshot.lines) {
    if (l.procurementType !== "WT_CONSIGNED" || !l.tracked) continue;
    const qty = consumptionDelta(l, input.prevCumulative, input.newCumulative);
    if (qty.isZero()) continue;
    out.push({
      id: input.newId(), completionId: input.completion.id, requirementLineId: l.id, materialItemCode: l.materialItemCode,
      warehouseCode: input.warehouseCode, qty, unit: l.stockUnit, postingDate: input.completion.completedOn,
      status: "PENDING_EXPORT", exportBatchId: null,
    });
  }
  return out;
}

export type IssueKind = "NEGATIVE_PROJECTED" | "ECOUNT_MISMATCH" | "MONTHLY_RETURN_DIFF" | "EXPORT_UNCONFIRMED" | "MISSING_MONTHLY_RETURN";

export interface ReconIssue {
  kind: IssueKind;
  warehouseCode: string;
  materialItemCode: string | null;
  expected: Decimal | null;
  actual: Decimal | null;
  diff: Decimal | null;
  openedAt: Date;
  status: "OPEN" | "CLOSED";
  cause?: string | null;
  closedBy?: string | null;
  closedAt?: Date | null;
}

export interface StockRow {
  warehouseCode: string;
  itemCode: string;
  qty: Decimal;
  /** false = 구버전·보류 재고 (세종 이동 권고에서 제외) */
  usable?: boolean;
  holdReason?: string | null;
}

const sk = (w: string, i: string) => `${w}\u0001${i}`;

/** 예상 재고 = 최근 스냅숏 − 그 뒤 ECOUNT 미반영 전기(PENDING·EXPORTED). */
export function projectedStock(snapshot: StockRow[], unconfirmed: Pick<ConsumptionPosting, "warehouseCode" | "materialItemCode" | "qty">[]): Map<string, Decimal> {
  const m = new Map<string, Decimal>();
  for (const r of snapshot) m.set(sk(r.warehouseCode, r.itemCode), (m.get(sk(r.warehouseCode, r.itemCode)) ?? dec(0)).plus(r.qty));
  for (const p of unconfirmed) m.set(sk(p.warehouseCode, p.materialItemCode), (m.get(sk(p.warehouseCode, p.materialItemCode)) ?? dec(0)).minus(p.qty));
  return m;
}

/** 전기 뒤 예상 재고가 0보다 작은 자재마다 NEGATIVE_PROJECTED. 저장은 막지 않습니다(ADR-M7-07). 이미 열린 예외는 다시 열지 않습니다. */
export function negativeIssues(projected: Map<string, Decimal>, touched: { warehouseCode: string; materialItemCode: string }[], open: ReconIssue[], now: Date): ReconIssue[] {
  const out: ReconIssue[] = [];
  const seen = new Set<string>();
  for (const t of touched) {
    const k = sk(t.warehouseCode, t.materialItemCode);
    if (seen.has(k)) continue;
    seen.add(k);
    const q = projected.get(k) ?? dec(0);
    if (q.gte(0)) continue;
    if (open.some((i) => i.status === "OPEN" && i.kind === "NEGATIVE_PROJECTED" && i.warehouseCode === t.warehouseCode && i.materialItemCode === t.materialItemCode)) continue;
    out.push({ kind: "NEGATIVE_PROJECTED", warehouseCode: t.warehouseCode, materialItemCode: t.materialItemCode, expected: q, actual: null, diff: null, openedAt: now, status: "OPEN" });
  }
  return out;
}

// ── ECOUNT 차감 엑셀 ─────────────────────────────────────────────
// ECOUNT 재고조정(출고) 업로드 양식에 맞춘 열. 실제 양식 열 이름은 ECOUNT 화면에서 확인 후 이 상수만 바꿉니다(가정 I-6).
export const ECOUNT_EXPORT_HEADER = ["일자", "창고코드", "품목코드", "수량", "적요"] as const;

export interface ExportBatch {
  id: string;
  fileSha256: string;
  file: Uint8Array;
  postingIds: string[];
  rowCount: number;
  createdAt: Date;
  createdBy: string;
  confirmedAt: Date | null;
  confirmedBy: string | null;
}

/** PENDING_EXPORT 전기를 (전기일, 창고, 품목)으로 묶어 한 파일로. 적요에 "SCM:배치ID:행번호". */
export async function buildEcountExport(postings: ConsumptionPosting[], batchId: string, createdBy: string, now: Date): Promise<{ batch: ExportBatch; rows: Cell[][] } | null> {
  const pending = postings.filter((p) => p.status === "PENDING_EXPORT");
  if (!pending.length) return null;
  const groups = new Map<string, { date: string; wh: string; item: string; qty: Decimal }>();
  for (const p of pending) {
    const k = `${p.postingDate}\u0001${p.warehouseCode}\u0001${p.materialItemCode}`;
    const g = groups.get(k) ?? { date: p.postingDate, wh: p.warehouseCode, item: p.materialItemCode, qty: dec(0) };
    g.qty = g.qty.plus(p.qty);
    groups.set(k, g);
  }
  const rows: Cell[][] = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .filter(([, g]) => !g.qty.isZero())
    .map(([, g], i) => [g.date, g.wh, g.item, decStr(g.qty, 3), `SCM:${batchId}:${i + 1}`]);
  const file = await writeWorkbook([{ name: "차감", header: [...ECOUNT_EXPORT_HEADER], rows }]);
  return {
    rows,
    batch: { id: batchId, fileSha256: sha256(file), file, postingIds: pending.map((p) => p.id), rowCount: rows.length, createdAt: now, createdBy, confirmedAt: null, confirmedBy: null },
  };
}

// ── 하루 1회 재고 대조(A28) ──────────────────────────────────────
export function tolerance(monthConsumption: Decimal): Decimal {
  return Decimal.max(dec(1), monthConsumption.abs().mul("0.01"));
}

/**
 * 기대 = 직전 스냅숏 + 그 사이 입고 − 그 사이 CONFIRMED_IN_ECOUNT 전기. 새 스냅숏과의 차이가 허용치를 넘거나
 * 새 스냅숏 값 자체가 음수면 ECOUNT_MISMATCH.
 */
export function reconcileDaily(input: {
  previous: StockRow[];
  current: StockRow[];
  receipts: StockRow[];
  confirmedPostings: Pick<ConsumptionPosting, "warehouseCode" | "materialItemCode" | "qty">[];
  monthConsumption: (warehouseCode: string, itemCode: string) => Decimal;
  scope: (warehouseCode: string, itemCode: string) => boolean; // WT 사급 대상만
  now: Date;
}): ReconIssue[] {
  const exp = new Map<string, Decimal>();
  const add = (w: string, i: string, q: Decimal) => exp.set(sk(w, i), (exp.get(sk(w, i)) ?? dec(0)).plus(q));
  input.previous.forEach((r) => add(r.warehouseCode, r.itemCode, r.qty));
  input.receipts.forEach((r) => add(r.warehouseCode, r.itemCode, r.qty));
  input.confirmedPostings.forEach((p) => add(p.warehouseCode, p.materialItemCode, p.qty.neg()));
  const cur = new Map<string, Decimal>();
  input.current.forEach((r) => cur.set(sk(r.warehouseCode, r.itemCode), (cur.get(sk(r.warehouseCode, r.itemCode)) ?? dec(0)).plus(r.qty)));
  const keys = [...new Set([...exp.keys(), ...cur.keys()])].sort();
  const out: ReconIssue[] = [];
  for (const k of keys) {
    const [w, i] = k.split("\u0001");
    if (!input.scope(w, i)) continue;
    const e = exp.get(k) ?? dec(0);
    const a = cur.get(k) ?? dec(0);
    const d = a.minus(e);
    if (a.lt(0) || d.abs().gt(tolerance(input.monthConsumption(w, i)))) {
      out.push({ kind: "ECOUNT_MISMATCH", warehouseCode: w, materialItemCode: i, expected: e, actual: a, diff: d, openedAt: input.now, status: "OPEN" });
    }
  }
  return out;
}

/** 월말 제조소 회신 vs 같은 날짜 ECOUNT 외주창고 수량. */
export function reconcileMonthlyReturn(input: {
  returned: StockRow[];
  ecount: StockRow[];
  monthConsumption: (warehouseCode: string, itemCode: string) => Decimal;
  now: Date;
}): ReconIssue[] {
  const ec = new Map(input.ecount.map((r) => [sk(r.warehouseCode, r.itemCode), r.qty]));
  const out: ReconIssue[] = [];
  for (const r of [...input.returned].sort((a, b) => sk(a.warehouseCode, a.itemCode).localeCompare(sk(b.warehouseCode, b.itemCode)))) {
    const e = ec.get(sk(r.warehouseCode, r.itemCode)) ?? dec(0);
    const d = r.qty.minus(e);
    if (d.abs().gt(tolerance(input.monthConsumption(r.warehouseCode, r.itemCode)))) {
      out.push({ kind: "MONTHLY_RETURN_DIFF", warehouseCode: r.warehouseCode, materialItemCode: r.itemCode, expected: e, actual: r.qty, diff: d, openedAt: input.now, status: "OPEN" });
    }
  }
  return out;
}

/** 같은 자재에서 실사 차이가 석 달 연속 같은 방향이면 손실률 검토 대상. */
export function lossRateReviewCandidates(history: { warehouseCode: string; itemCode: string; month: string; diff: Decimal; cause: string | null }[]): string[] {
  const by = new Map<string, { month: string; sign: number }[]>();
  for (const h of history) {
    if (h.cause !== "PHYSICAL_COUNT") continue;
    const k = sk(h.warehouseCode, h.itemCode);
    const arr = by.get(k) ?? [];
    arr.push({ month: h.month, sign: h.diff.isZero() ? 0 : h.diff.isPositive() ? 1 : -1 });
    by.set(k, arr);
  }
  const out: string[] = [];
  for (const [k, arr] of by) {
    const last = arr.sort((a, b) => a.month.localeCompare(b.month)).slice(-3);
    if (last.length === 3 && last[0].sign !== 0 && last.every((x) => x.sign === last[0].sign)) out.push(k.replace("\u0001", ":"));
  }
  return out.sort();
}

export function closeIssue(issue: ReconIssue, cause: string, by: string, at: Date): ReconIssue {
  if (!cause.trim() || !by.trim()) throw new Error("예외는 원인과 처리자를 적어야 닫힙니다");
  if (issue.status === "CLOSED") throw new Error("이미 닫힌 예외입니다");
  return { ...issue, status: "CLOSED", cause, closedBy: by, closedAt: at };
}

// ── 일일 경고(FF-22) ─────────────────────────────────────────────
export interface DailyAlert {
  kind: "ISSUE_OPEN_OVER_10_DAYS" | "EXPORT_UNCONFIRMED_OVER_1_DAY" | "MISSING_MONTHLY_RETURN";
  ref: string;
  message: string;
}

/** 승인자 화면 경고 목록. 월 회신은 다음 달 5일(KST)까지 없으면 경고합니다(가정 I-7). */
export function dailyAlerts(input: {
  now: Date;
  issues: (ReconIssue & { id: string })[];
  exportBatches: Pick<ExportBatch, "id" | "createdAt" | "confirmedAt">[];
  manufacturers: { id: string; name: string; consignedStock: boolean }[];
  monthlyReturns: { manufacturerId: string; month: string }[];
}): DailyAlert[] {
  const today = kstDate(input.now);
  const out: DailyAlert[] = [];
  for (const i of input.issues) {
    if (i.status === "OPEN" && addDays(kstDate(i.openedAt), 10) < today) {
      out.push({ kind: "ISSUE_OPEN_OVER_10_DAYS", ref: i.id, message: `${i.kind} ${i.materialItemCode ?? ""} 예외가 10일 넘게 열려 있습니다` });
    }
  }
  for (const b of input.exportBatches) {
    if (!b.confirmedAt && input.now.getTime() - b.createdAt.getTime() > 86_400_000) {
      out.push({ kind: "EXPORT_UNCONFIRMED_OVER_1_DAY", ref: b.id, message: `차감 엑셀 ${b.id}을 만든 뒤 하루가 지나도록 반영 완료가 없습니다` });
    }
  }
  const prevMonth = previousMonth(today.slice(0, 7));
  if (today.slice(8) > "05") {
    for (const mf of input.manufacturers.filter((x) => x.consignedStock)) {
      if (!input.monthlyReturns.some((r) => r.manufacturerId === mf.id && r.month === prevMonth)) {
        out.push({ kind: "MISSING_MONTHLY_RETURN", ref: `${mf.id}:${prevMonth}`, message: `${mf.name} ${prevMonth} 월말 사급재고 회신이 없습니다` });
      }
    }
  }
  return out.sort((a, b) => a.kind.localeCompare(b.kind) || a.ref.localeCompare(b.ref));
}

export {
  buildMonthlyReconReportWorkbook,
  derivePcsPerPack,
  MonthlyStockParseError,
  parseMonthlyStockWorkbook,
  reconcileMonthlyStock,
  type LedgerItemSummary,
  type LedgerLotRow,
  type MonthlyReconLineResult,
  type MonthlyReconUnitMode,
  type ParsedMonthlyStockWorkbook,
} from "./monthly-stock-ledger";
