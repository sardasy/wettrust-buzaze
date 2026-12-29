"use client";

import React, { useMemo, useState } from "react";
import { AlertOctagon } from "lucide-react";
import type { ExceptionReceiptView, PurchaseOrderView } from "./types";
import { kstDate } from "@/modules/m7/shared/time";

const SOURCE_LABELS: Record<string, { label: string; cls: string }> = {
  MANUAL: { label: "입고확인", cls: "bg-emerald-100 text-emerald-800" },
  EXCEPTION_SHORTAGE: { label: "부족", cls: "bg-amber-100 text-amber-800" },
  EXCEPTION_DEFECT: { label: "불량", cls: "bg-rose-100 text-rose-800" },
  EXCEPTION_RETURN: { label: "반품", cls: "bg-purple-100 text-purple-800" },
};

export function ExceptionReceiptPanel({
  orders,
  exceptions,
  onCreated,
  onNotify,
}: {
  orders: PurchaseOrderView[];
  exceptions: ExceptionReceiptView[];
  onCreated: () => Promise<void>;
  onNotify: (msg: { type: "ok" | "err"; text: string }) => void;
}) {
  const [lineQuery, setLineQuery] = useState("");
  const [poLineId, setPoLineId] = useState("");
  const [exceptionType, setExceptionType] = useState<
    "PARTIAL_RECEIPT" | "SHORTAGE" | "DEFECT" | "RETURN"
  >("PARTIAL_RECEIPT");
  const [receiptDate, setReceiptDate] = useState(kstDate(new Date()));
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [evidenceRef, setEvidenceRef] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const allLines = useMemo(
    () =>
      orders.flatMap((o) =>
        o.lines.map((l) => ({
          id: l.id,
          searchText: `${o.poNumber} ${o.vendor.name} ${l.itemName} ${l.deliveryLocation || ""}`.toLowerCase(),
          label: `${o.poNumber} | ${o.vendor.name} | ${l.itemName} (납품처: ${
            l.deliveryLocation || "-"
          }, 발주 ${Number(l.orderQty).toLocaleString()} ${l.unit})`,
        }))
      ),
    [orders]
  );

  const filteredLines = useMemo(() => {
    const q = lineQuery.trim().toLowerCase();
    if (!q) return allLines;
    return allLines.filter((l) => l.searchText.includes(q));
  }, [allLines, lineQuery]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!poLineId) {
      onNotify({ type: "err", text: "대상 발주 품목을 선택해 주세요." });
      return;
    }
    if (exceptionType !== "PARTIAL_RECEIPT" && (!reason.trim() || !evidenceRef.trim())) {
      onNotify({
        type: "err",
        text: "예외 사유와 제조소 연락 근거(통화·메일·파일명 등)는 필수입니다.",
      });
      return;
    }

    setSubmitting(true);
    try {
      const payload =
        exceptionType === "PARTIAL_RECEIPT"
          ? {
              mode: "manual",
              receiptCode: `RCV-${receiptDate.replace(/-/g, "")}-${Math.floor(100 + Math.random() * 900)}`,
              poLineId,
              receiptDate,
              type: "RECEIPT",
              quantity: Number(quantity),
              note: [reason.trim(), evidenceRef.trim()].filter(Boolean).join(" / ") || "부분입고",
            }
          : {
              mode: "exception",
              poLineId,
              exceptionType,
              receiptDate,
              quantity: Number(quantity),
              reason: reason.trim(),
              evidenceRef: evidenceRef.trim(),
            };
      const res = await fetch("/api/procurement/receipts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ type: "err", text: data.error || "예외 입고 등록 실패" });
        return;
      }
      onNotify({
        type: "ok",
        text:
          exceptionType === "PARTIAL_RECEIPT"
            ? `입고 확인(${data.receipt.receiptCode})이 등록되어 발주 잔량이 차감되었습니다.`
            : `예외 입고(${data.receipt.receiptCode})가 제조소 연락 근거와 함께 등록되었습니다.`,
      });
      setQuantity("");
      setReason("");
      setEvidenceRef("");
      await onCreated();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700">
        <div className="flex items-center gap-2 font-bold text-slate-900">
          <AlertOctagon className="h-4 w-4 text-rose-600" />
          예외 입고 등록 전용 (부족 · 불량 · 반품)
        </div>
        <p className="mt-1">
          일상 입고는 별도로 입력하지 않으며, 월말 <strong>업체 마감확인서 회신 수량</strong>으로 자동 확정됩니다.
          이 화면은 제조소로부터 부족·불량·반품 연락을 받은 예외 건만 연락 근거와 함께 기록합니다.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="sm:col-span-2 lg:col-span-4">
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="block text-xs font-medium text-slate-600">대상 발주 라인 *</label>
              <span className="text-[11px] text-slate-400">
                검색 결과 {filteredLines.length} / {allLines.length}행
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                type="text"
                placeholder="업체명·품목명·발주번호·납품처 검색..."
                value={lineQuery}
                onChange={(e) => setLineQuery(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
              <select
                required
                value={poLineId}
                onChange={(e) => setPoLineId(e.target.value)}
                className="sm:col-span-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                <option value="">발주번호 / 업체 / 품목 선택...</option>
                {filteredLines.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">예외 유형 *</label>
            <select
              value={exceptionType}
              onChange={(e) =>
                setExceptionType(
                  e.target.value as "PARTIAL_RECEIPT" | "SHORTAGE" | "DEFECT" | "RETURN"
                )
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold"
            >
              <option value="PARTIAL_RECEIPT">부분입고 (발주 잔량 차감)</option>
              <option value="SHORTAGE">부족 (SHORTAGE)</option>
              <option value="DEFECT">불량 (DEFECT)</option>
              <option value="RETURN">반품 (RETURN)</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">발생일 *</label>
            <input
              type="date"
              required
              value={receiptDate}
              onChange={(e) => setReceiptDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">예외 수량 *</label>
            <input
              type="number"
              step="any"
              min="0.001"
              required
              placeholder="수량"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              제조소 연락 근거 {exceptionType === "PARTIAL_RECEIPT" ? "(선택)" : "(필수) *"}
            </label>
            <input
              type="text"
              required={exceptionType !== "PARTIAL_RECEIPT"}
              placeholder="예: 12/16 다이아제약 입고확인서 / 메일"
              value={evidenceRef}
              onChange={(e) => setEvidenceRef(e.target.value)}
              className={`w-full rounded-lg border px-3 py-1.5 text-sm ${
                exceptionType === "PARTIAL_RECEIPT"
                  ? "border-slate-300 bg-white"
                  : "border-rose-300 bg-rose-50/30"
              }`}
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-3">
            <label className="mb-1 block text-xs font-medium text-slate-600">
              {exceptionType === "PARTIAL_RECEIPT" ? "비고 / 메모 (선택)" : "예외 사유 (필수) *"}
            </label>
            <input
              type="text"
              required={exceptionType !== "PARTIAL_RECEIPT"}
              placeholder={
                exceptionType === "PARTIAL_RECEIPT"
                  ? "예: 1차 입고 확인 완료"
                  : "예: 인쇄 번짐 불량 200ea 반품 협의 완료"
              }
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>

          <div className="flex items-end">
            <button
              type="submit"
              disabled={submitting}
              className={`w-full rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                exceptionType === "PARTIAL_RECEIPT"
                  ? "bg-emerald-600 hover:bg-emerald-700"
                  : "bg-rose-600 hover:bg-rose-700"
              }`}
            >
              {submitting
                ? "등록 중..."
                : exceptionType === "PARTIAL_RECEIPT"
                ? "입고 확인 등록"
                : "예외 입고 등록"}
            </button>
          </div>
        </div>
      </form>

      {/* Exception History Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-200 px-4 py-3">
          <h3 className="text-sm font-bold text-slate-900">
            입고 확인 · 예외 입고 이력 ({exceptions.length}건)
          </h3>
        </div>
        <table className="min-w-full divide-y divide-slate-200 text-xs">
          <thead className="bg-slate-50 font-semibold text-slate-600">
            <tr>
              <th className="px-3 py-2.5 text-center">유형</th>
              <th className="px-3 py-2.5 text-center">발생일</th>
              <th className="px-3 py-2.5 text-left">발주번호</th>
              <th className="px-3 py-2.5 text-left">업체 / 품목</th>
              <th className="px-3 py-2.5 text-right">수량</th>
              <th className="px-3 py-2.5 text-left">예외 사유</th>
              <th className="px-3 py-2.5 text-left">제조소 연락 근거</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {exceptions.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                  등록된 부족·불량·반품 예외 입고 이력이 없습니다.
                </td>
              </tr>
            ) : (
              exceptions.map((ex) => {
                const badge = SOURCE_LABELS[ex.source] ?? {
                  label: "예외",
                  cls: "bg-slate-100 text-slate-700",
                };
                return (
                  <tr key={ex.id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2.5 text-center">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-center font-mono text-slate-600">
                      {ex.receiptDate}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-indigo-700">
                      {ex.poLine.order.poNumber}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-900">
                        {ex.poLine.order.vendor.name}
                      </div>
                      <div className="text-slate-600">{ex.poLine.itemName}</div>
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-mono font-bold ${
                        ex.source === "MANUAL" ? "text-emerald-700" : "text-rose-700"
                      }`}
                    >
                      {ex.source === "MANUAL" ? "+" : "-"}
                      {Number(ex.quantity).toLocaleString()} {ex.poLine.unit}
                    </td>
                    <td className="px-3 py-2.5 text-slate-800">{ex.returnReason || ex.note || "-"}</td>
                    <td className="px-3 py-2.5 font-medium text-indigo-800">
                      {ex.evidenceRef || "-"}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
