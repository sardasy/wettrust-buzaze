// production-order: 생산발주 라인과 생산완료 실적. 다른 업무 모듈을 import하지 않습니다(FF-20).
export type ProdLineStatus = "DRAFT" | "CONFIRMED" | "IN_PRODUCTION" | "COMPLETED" | "CLOSED_SHORT" | "CANCELLED";

export interface ProdLine {
  id: string;
  orderId: string;
  lineNo: number;
  manufacturerId: string;
  finishedItemCode: string;
  orderQty: number; // 포장 수(개). 카톤 수가 아님(A15)
  dueDate: string; // YYYY-MM-DD
  status: ProdLineStatus;
  completedQty: number; // 캐시. 원본은 완료 실적 합계
  confirmedAt: Date | null;
  confirmedBy: string | null;
}

export interface Completion {
  id: string;
  poLineId: string;
  seq: number;
  qty: number; // 정정은 음수(역분개)만
  cumulativeQty: number;
  completedOn: string; // YYYY-MM-DD
  lotNo: string | null;
  sourceKey: string;
  reversalOfId: string | null;
  enteredBy: string;
}

export interface CompletionInput {
  qty: number;
  completedOn: string;
  lotNo?: string | null;
  sourceKey: string;
  reversalOfId?: string | null;
  enteredBy: string;
}

export type CompletionPlan =
  | { ok: true; completion: Omit<Completion, "id">; prevCumulative: number; newStatus: ProdLineStatus }
  | { ok: false; code: "LINE_NOT_OPEN" | "DUPLICATE_SOURCE_KEY" | "INVALID_QTY" | "REVERSAL_INVALID" | "OVER_LIMIT" | "NEGATIVE_CUMULATIVE"; message: string };

const OPEN: ProdLineStatus[] = ["CONFIRMED", "IN_PRODUCTION", "COMPLETED"];

/** 초과 생산은 발주 수량의 110%까지(A15). 정수 산술로 비교합니다. */
export function withinOverLimit(cumulative: number, orderQty: number): boolean {
  return cumulative * 10 <= orderQty * 11;
}

export function planCompletion(line: ProdLine, existing: Completion[], input: CompletionInput, carton?: { cartons: number; baseQty: number }): CompletionPlan {
  const qty = carton ? carton.cartons * carton.baseQty : input.qty; // 카톤 수 회신은 포장 수로 바꿔 저장
  if (!OPEN.includes(line.status)) return { ok: false, code: "LINE_NOT_OPEN", message: `라인 상태 ${line.status}에서는 완료를 넣을 수 없습니다` };
  if (existing.some((c) => c.sourceKey === input.sourceKey)) return { ok: false, code: "DUPLICATE_SOURCE_KEY", message: "같은 회신 번호의 완료가 이미 있습니다" };
  if (!Number.isInteger(qty) || qty === 0) return { ok: false, code: "INVALID_QTY", message: "수량은 0이 아닌 정수여야 합니다" };
  const sorted = [...existing].sort((a, b) => a.seq - b.seq);
  const prevCumulative = sorted.length ? sorted[sorted.length - 1].cumulativeQty : 0;
  if (qty < 0) {
    const orig = existing.find((c) => c.id === input.reversalOfId);
    if (!orig || orig.qty <= 0 || orig.reversalOfId || existing.some((c) => c.reversalOfId === orig.id) || orig.qty !== -qty) {
      return { ok: false, code: "REVERSAL_INVALID", message: "음수 완료는 되돌릴 원래 완료를 지정하고 같은 수량이어야 합니다" };
    }
  } else if (input.reversalOfId) {
    return { ok: false, code: "REVERSAL_INVALID", message: "양수 완료에는 역분개 대상을 지정할 수 없습니다" };
  }
  const cumulativeQty = prevCumulative + qty;
  if (cumulativeQty < 0) return { ok: false, code: "NEGATIVE_CUMULATIVE", message: "누적 완료 수량이 0보다 작아집니다" };
  if (!withinOverLimit(cumulativeQty, line.orderQty)) return { ok: false, code: "OVER_LIMIT", message: "누적 완료가 발주 수량의 110%를 넘습니다" };
  return {
    ok: true,
    prevCumulative,
    newStatus: cumulativeQty >= line.orderQty ? "COMPLETED" : "IN_PRODUCTION",
    completion: {
      poLineId: line.id, seq: (sorted.length ? sorted[sorted.length - 1].seq : 0) + 1, qty, cumulativeQty,
      completedOn: input.completedOn, lotNo: input.lotNo ?? null, sourceKey: input.sourceKey,
      reversalOfId: input.reversalOfId ?? null, enteredBy: input.enteredBy,
    },
  };
}

export function canRefix(line: ProdLine, completions: Completion[]): boolean {
  return (line.status === "CONFIRMED" || line.status === "IN_PRODUCTION") && completions.length === 0;
}
