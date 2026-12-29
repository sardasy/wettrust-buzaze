"use client";

import { useState } from "react";

interface LatePurchase {
  poNumber: string;
  vendorName: string;
  materialItemCode: string;
  materialItemName: string;
  openQty: string;
  unit: string;
  requestedDeliveryDate: string | null;
}

interface EditLog {
  id: string;
  field: string;
  beforeValue: string | null;
  afterValue: string | null;
  reason: string | null;
  editedBy: string;
  editedAt: string;
}

interface SaveResult {
  dueDate: string;
  updatedLineCount: number;
  skippedLineCount: number;
  needDate: string | null;
  mrpRunId: string | null;
  latePurchases: LatePurchase[];
}

const FIELD_LABEL: Record<string, string> = { dueDate: "납기일", deliveryLocation: "납품처" };

/** 접수한 주문의 납기일·납품처 수정. 전환한 주문이면 생산발주 납기와 MRP도 함께 바뀝니다(ADR-007). */
export function OrderDeliveryEditor({
  order,
  blocked,
  onSaved,
}: {
  order: { id: string; status: "RECEIVED" | "CONVERTED" | "CANCELLED"; dueDate: string; deliveryLocation: string | null; editLogs?: EditLog[] };
  /** 처리하지 않은 고객 변경 요청이 있음 */
  blocked: boolean;
  onSaved: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [dueDate, setDueDate] = useState(order.dueDate);
  const [location, setLocation] = useState(order.deliveryLocation ?? "");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SaveResult | null>(null);

  const converted = order.status === "CONVERTED";
  const dueChanged = dueDate !== order.dueDate;
  const changed = dueChanged || location.trim() !== (order.deliveryLocation ?? "").trim();
  const logs = (order.editLogs ?? []).filter((l) => l.field in FIELD_LABEL);

  const start = () => {
    setDueDate(order.dueDate);
    setLocation(order.deliveryLocation ?? "");
    setReason("");
    setError(null);
    setResult(null);
    setOpen(true);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/m7/customer-orders/${order.id}/delivery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 바꾸지 않은 값은 보내지 않습니다.
        body: JSON.stringify({ ...(dueChanged ? { dueDate } : {}), deliveryLocation: location, reason }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "수정하지 못했습니다.");
      setResult(json as SaveResult);
      setOpen(false);
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "수정하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2.5 text-xs text-slate-700">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span>
          납기일: <strong className="font-mono">{order.dueDate}</strong>
        </span>
        <span>
          납품처: <strong>{order.deliveryLocation || "미입력"}</strong>
        </span>
        {order.status !== "CANCELLED" && !open && (
          <button
            type="button"
            onClick={start}
            disabled={blocked}
            className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            {converted ? "납기 조정" : "납기·납품처 수정"}
          </button>
        )}
        {blocked && order.status !== "CANCELLED" && (
          <span className="text-[11px] text-rose-700">접수 대기 큐의 고객 요청을 먼저 처리하면 수정할 수 있습니다.</span>
        )}
      </div>

      {open && (
        <form onSubmit={save} className="mt-2 border-t border-slate-200 pt-2">
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-[11px] font-semibold text-slate-600">
              새 납기일
              <input
                type="date"
                required
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="mt-1 block rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
              />
            </label>
            <label className="text-[11px] font-semibold text-slate-600">
              납품처
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                className="mt-1 block w-56 rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              />
            </label>
            <label className="min-w-48 flex-1 text-[11px] font-semibold text-slate-600">
              수정 사유 (필수)
              <input
                type="text"
                required
                value={reason}
                placeholder="예: 고객 전화로 납기 변경 요청"
                onChange={(e) => setReason(e.target.value)}
                className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              />
            </label>
            <button
              type="submit"
              disabled={saving || !changed || !reason.trim()}
              className="rounded bg-violet-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-violet-700 disabled:opacity-50"
            >
              {saving ? "저장 중..." : converted && dueChanged ? "저장하고 MRP 다시 계산" : "저장"}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="rounded border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-600">
              취소
            </button>
          </div>
          {converted && dueChanged && (
            <p className="mt-1.5 text-[11px] text-slate-600">
              끝나지 않은 생산발주의 납기도 함께 바뀝니다. 이미 낸 부자재 발주는 바뀌지 않습니다.
            </p>
          )}
          {error && (
            <p role="alert" className="mt-1.5 text-[11px] font-semibold text-rose-700">
              {error}
            </p>
          )}
        </form>
      )}

      {result && (
        <div role="status" className="mt-2 border-t border-slate-200 pt-2">
          <p className="font-semibold text-emerald-800">
            저장했습니다.
            {result.mrpRunId &&
              ` 생산발주 ${result.updatedLineCount}개 품목의 납기를 ${result.dueDate}로 바꾸고 MRP를 다시 계산했습니다(자재 필요일 ${result.needDate}).`}
            {result.skippedLineCount > 0 && ` 생산이 끝난 ${result.skippedLineCount}개 품목은 그대로 두었습니다.`}
          </p>
          {result.latePurchases.length > 0 && (
            <div className="mt-1.5 rounded border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-950">
              <p className="font-semibold">
                필요일({result.needDate})보다 늦게 오거나 납기가 없는 부자재 발주 {result.latePurchases.length}건 — 업체와 납기를 협의하세요. MRP는 이 수량을 다시 권고하지 않을 수 있습니다.
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {result.latePurchases.map((p) => (
                  <li key={`${p.poNumber}-${p.materialItemCode}`}>
                    {p.poNumber} · {p.vendorName} · {p.materialItemName}({p.materialItemCode}) {Number(p.openQty).toLocaleString("ko-KR")} {p.unit} · 납기요청일 {p.requestedDeliveryDate ?? "없음"}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {logs.length > 0 && (
        <details className="mt-1.5 text-[11px] text-slate-600">
          <summary className="cursor-pointer">납기·납품처 수정 이력 {logs.length}건</summary>
          <ul className="mt-1 space-y-0.5">
            {logs.map((l) => (
              <li key={l.id}>
                {new Date(l.editedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} · {FIELD_LABEL[l.field]} {l.beforeValue || "없음"} → {l.afterValue || "없음"} · {l.reason} ({l.editedBy})
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
