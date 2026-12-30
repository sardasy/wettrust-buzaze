"use client";

import React, { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, Plus, Send, Trash2 } from "lucide-react";
import type {
  ConfirmationReplyWarningView,
  ConfirmationView,
  ProcurementVendor,
  PurchaseOrderView,
} from "./types";

interface ReplyDraftRow {
  poLineId: string | null;
  poNumber: string;
  itemName: string;
  unit: string;
  remainingQty: number | null;
  repliedQty: string;
  unitPrice: string;
  taxType: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
}

function fmtWon(n: number): string {
  return `${Math.round(n).toLocaleString("ko-KR")}원`;
}

export function ConfirmationReplyPanel({
  yearMonth,
  vendors,
  orders,
  confirmations,
  onChanged,
  onNotify,
}: {
  yearMonth: string | null;
  vendors: ProcurementVendor[];
  orders: PurchaseOrderView[];
  confirmations: ConfirmationView[];
  onChanged: () => Promise<void>;
  onNotify: (msg: { type: "ok" | "err"; text: string }) => void;
}) {
  const [selectedVendorId, setSelectedVendorId] = useState("");
  const [activeReplyConf, setActiveReplyConf] = useState<ConfirmationView | null>(null);
  const [replyDate, setReplyDate] = useState(yearMonth ? `${yearMonth}-28` : "");
  const [replyRows, setReplyRows] = useState<ReplyDraftRow[]>([]);
  const [latestWarnings, setLatestWarnings] = useState<ConfirmationReplyWarningView[]>([]);
  const [busy, setBusy] = useState(false);

  const openPoLinesByVendor = useMemo(() => {
    const map = new Map<string, PurchaseOrderView["lines"]>();
    for (const o of orders) {
      const existing = map.get(o.vendorId) ?? [];
      for (const l of o.lines) {
        existing.push({ ...l, note: o.poNumber });
      }
      map.set(o.vendorId, existing);
    }
    return map;
  }, [orders]);

  function openReplyEditor(conf: ConfirmationView) {
    setActiveReplyConf(conf);
    setReplyDate(`${conf.yearMonth}-28`);
    setLatestWarnings(conf.replyWarnings ?? []);

    const vendorPoLines = orders
      .filter((o) => o.vendorId === conf.vendorId)
      .flatMap((o) =>
        o.lines
          .filter((l) => l.remainingQty > 0.0005)
          .map((l) => ({
            poLineId: l.id,
            poNumber: o.poNumber,
            itemName: l.itemName,
            unit: l.unit,
            remainingQty: l.remainingQty,
            repliedQty: String(l.remainingQty),
            unitPrice: String(l.unitPrice),
            taxType: l.taxType,
          }))
      );

    if (vendorPoLines.length > 0) {
      setReplyRows(vendorPoLines);
    } else {
      setReplyRows([
        {
          poLineId: null,
          poNumber: "미발주",
          itemName: "",
          unit: "ea",
          remainingQty: null,
          repliedQty: "",
          unitPrice: "",
          taxType: conf.vendor.taxType ?? "TAXABLE",
        },
      ]);
    }
  }

  function addUnorderedRow() {
    setReplyRows((prev) => [
      ...prev,
      {
        poLineId: null,
        poNumber: "미발주",
        itemName: "",
        unit: "ea",
        remainingQty: null,
        repliedQty: "",
        unitPrice: "",
        taxType: activeReplyConf?.vendor.taxType ?? "TAXABLE",
      },
    ]);
  }

  async function handleGenerateConfirmation() {
    if (!selectedVendorId) {
      onNotify({ type: "err", text: "마감확인서를 생성할 업체를 선택해 주세요." });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/procurement/confirmations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "generate",
          yearMonth,
          vendorId: selectedVendorId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ type: "err", text: data.error || "마감확인서 생성 실패" });
        return;
      }
      onNotify({
        type: "ok",
        text: `마감확인서 ${data.confirmation.confirmationNo} 초안이 생성되었습니다.`,
      });
      await onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleSend(confirmationId: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/procurement/confirmations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send", confirmationId }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ type: "err", text: data.error || "발송 처리 실패" });
        return;
      }
      onNotify({
        type: "ok",
        text: `${data.confirmation.confirmationNo} 발송 완료 처리되었습니다.`,
      });
      await onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleRevise(confirmationId: string) {
    const reason = window.prompt("수정본(-R1) 생성 사유를 입력해 주세요:", "업체 회신 수량 정정");
    if (!reason) return;
    setBusy(true);
    try {
      const res = await fetch("/api/procurement/confirmations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "revise",
          confirmationId,
          revisionReason: reason,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ type: "err", text: data.error || "수정본 생성 실패" });
        return;
      }
      onNotify({
        type: "ok",
        text: `수정본 ${data.confirmation.confirmationNo}이(가) 생성되었습니다.`,
      });
      await onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitReply(e: React.FormEvent) {
    e.preventDefault();
    if (!activeReplyConf) return;
    const validRows = replyRows.filter(
      (r) => r.itemName.trim() && Number(r.repliedQty) > 0
    );
    if (validRows.length === 0) {
      onNotify({ type: "err", text: "회신 수량이 0보다 큰 품목을 1건 이상 입력해 주세요." });
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/procurement/confirmations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reply",
          confirmationId: activeReplyConf.id,
          replyDate,
          lines: validRows.map((r) => ({
            poLineId: r.poLineId,
            itemName: r.itemName.trim(),
            unit: r.unit || "ea",
            repliedQty: Number(r.repliedQty),
            unitPrice: Number(r.unitPrice || 0),
            taxType: r.taxType,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ type: "err", text: data.error || "회신 수량 확정 실패" });
        return;
      }
      const warns: ConfirmationReplyWarningView[] = data.warnings ?? [];
      setLatestWarnings(warns);
      onNotify({
        type: "ok",
        text: `${data.confirmation.confirmationNo} 회신 수량으로 입고 확정 완료 (${fmtWon(
          data.confirmation.totalAmount
        )}, WARNING ${warns.length}건)`,
      });
      setActiveReplyConf(null);
      await onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleExportEcountPurchase() {
    setBusy(true);
    try {
      const res = await fetch("/api/procurement/ecount-export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          docType: "PURCHASE_RECEIPT",
          yearMonth,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        onNotify({ type: "err", text: err.error || "ECOUNT 구매입력 엑셀 생성 실패" });
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ECOUNT_구매입력_${yearMonth}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify({ type: "ok", text: "ECOUNT 구매입력(22열) 엑셀 다운로드 완료" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Top Bar: Generate + Export */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedVendorId}
            onChange={(e) => setSelectedVendorId(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
          >
            <option value="">확인서 생성 업체 선택...</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} (발주 {openPoLinesByVendor.get(v.id)?.length ?? 0}행)
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy}
            onClick={handleGenerateConfirmation}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            {yearMonth} 마감확인서 생성
          </button>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={handleExportEcountPurchase}
          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5" />
          ECOUNT 구매입력(22열) 엑셀 다운로드
        </button>
      </div>

      {/* Latest Auto-Check WARNING Banner */}
      {latestWarnings.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-bold text-amber-900">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            회신 수량 자동 검사 WARNING ({latestWarnings.length}건)
          </div>
          <ul className="space-y-1 text-xs text-amber-900">
            {latestWarnings.map((w, i) => (
              <li key={i} className="flex items-center gap-2">
                <span className="rounded bg-amber-200 px-1.5 py-0.5 font-mono text-[10px] font-bold">
                  {w.code}
                </span>
                <span>{w.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Reply Input Drawer */}
      {activeReplyConf && (
        <form
          onSubmit={handleSubmitReply}
          className="rounded-xl border-2 border-indigo-300 bg-indigo-50/30 p-5 shadow-xs"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-bold text-indigo-950">
                업체 회신 수량 입력 → 자동 입고 확정 [{activeReplyConf.confirmationNo} ·{" "}
                {activeReplyConf.vendor.name}]
              </h4>
              <p className="text-xs text-slate-600">
                회신 수량 &gt; 발주 잔량 또는 발주 없는 품목 청구는 차단하지 않고{" "}
                <strong className="text-amber-700">WARNING</strong>으로 자동 표시됩니다.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs font-medium text-slate-600">회신 기준일</label>
              <input
                type="date"
                required
                value={replyDate}
                onChange={(e) => setReplyDate(e.target.value)}
                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs"
              />
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 font-semibold text-slate-600">
                <tr>
                  <th className="px-3 py-2 text-left">발주번호</th>
                  <th className="px-3 py-2 text-left">품목명</th>
                  <th className="px-3 py-2 text-right">발주 잔량</th>
                  <th className="px-3 py-2 text-right">업체 회신 수량 *</th>
                  <th className="px-3 py-2 text-right">단가</th>
                  <th className="px-3 py-2 text-center">사전 검사</th>
                  <th className="px-3 py-2 text-center">제외</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {replyRows.map((row, idx) => {
                  const qtyNum = Number(row.repliedQty || 0);
                  const isUnordered = !row.poLineId;
                  const isOver =
                    !isUnordered &&
                    row.remainingQty !== null &&
                    qtyNum > row.remainingQty + 0.0005;
                  return (
                    <tr key={idx}>
                      <td className="px-3 py-2 font-mono">
                        {isUnordered ? (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-800">
                            미발주
                          </span>
                        ) : (
                          row.poNumber
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {isUnordered ? (
                          <input
                            type="text"
                            required
                            placeholder="발주 없는 청구 품목명"
                            value={row.itemName}
                            onChange={(e) =>
                              setReplyRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, itemName: e.target.value } : r
                                )
                              )
                            }
                            className="w-52 rounded border border-amber-300 px-2 py-1 text-xs"
                          />
                        ) : (
                          <span className="font-medium text-slate-900">{row.itemName}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-slate-500">
                        {row.remainingQty !== null
                          ? `${row.remainingQty.toLocaleString()} ${row.unit}`
                          : "-"}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={row.repliedQty}
                          onChange={(e) =>
                            setReplyRows((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, repliedQty: e.target.value } : r
                              )
                            )
                          }
                          className={`w-28 rounded border px-2 py-1 text-right font-mono text-xs ${
                            isOver ? "border-amber-400 bg-amber-50" : "border-slate-300"
                          }`}
                        />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={row.unitPrice}
                          onChange={(e) =>
                            setReplyRows((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, unitPrice: e.target.value } : r
                              )
                            )
                          }
                          className="w-24 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs"
                        />
                      </td>
                      <td className="px-3 py-2 text-center">
                        {isUnordered ? (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                            WARNING: 미발주 청구
                          </span>
                        ) : isOver ? (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                            WARNING: 잔량 초과
                          </span>
                        ) : (
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                            정상
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            setReplyRows((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={addUnorderedRow}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
            >
              <Plus className="h-3.5 w-3.5" />
              발주 없는 품목 추가 (WARNING 검사)
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveReplyConf(null)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                회신 수량으로 입고 확정
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Confirmation List Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
            <tr>
              <th className="px-4 py-3 text-left">확인서 번호</th>
              <th className="px-4 py-3 text-left">업체명</th>
              <th className="px-4 py-3 text-center">상태</th>
              <th className="px-4 py-3 text-center">자동 검사</th>
              <th className="px-4 py-3 text-right">공급가액</th>
              <th className="px-4 py-3 text-right">부가세</th>
              <th className="px-4 py-3 text-right">합계</th>
              <th className="px-4 py-3 text-center">작업</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {confirmations.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                  {yearMonth} 기준 생성된 마감확인서가 없습니다.
                </td>
              </tr>
            ) : (
              confirmations.map((c) => {
                const warns = Array.isArray(c.replyWarnings) ? c.replyWarnings : [];
                return (
                  <tr key={c.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-indigo-700">
                      {c.confirmationNo}
                      {c.revisionReason && (
                        <div className="text-[11px] font-normal text-slate-500">
                          사유: {c.revisionReason}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-900">{c.vendor.name}</td>
                    <td className="px-4 py-3 text-center">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          c.status === "REPLIED"
                            ? "bg-emerald-50 text-emerald-700"
                            : c.status === "SENT"
                            ? "bg-sky-50 text-sky-700"
                            : c.status === "SUPERSEDED"
                            ? "bg-slate-100 text-slate-400 line-through"
                            : "bg-amber-50 text-amber-700"
                        }`}
                      >
                        {c.status === "REPLIED"
                          ? "회신확정"
                          : c.status === "SENT"
                          ? "발송완료"
                          : c.status === "SUPERSEDED"
                          ? "대체됨"
                          : "초안"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-center">
                      {warns.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => setLatestWarnings(warns)}
                          className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 hover:bg-amber-200"
                        >
                          <AlertTriangle className="h-3 w-3" />
                          WARNING {warns.length}
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs">
                      {fmtWon(c.supplyAmount)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs">
                      {fmtWon(c.vatAmount)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-bold text-slate-900">
                      {fmtWon(c.totalAmount)}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <div className="flex flex-wrap items-center justify-center gap-1.5">
                        {c.status === "DRAFT" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleSend(c.id)}
                            className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-2 py-1 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                          >
                            <Send className="h-3 w-3" />
                            발송
                          </button>
                        )}
                        {(c.status === "DRAFT" || c.status === "SENT") && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openReplyEditor(c)}
                            className="rounded bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-700"
                          >
                            회신 수량 입력
                          </button>
                        )}
                        {(c.status === "SENT" || c.status === "REPLIED") && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleRevise(c.id)}
                            className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                          >
                            수정본(-R{c.revision + 1})
                          </button>
                        )}
                      </div>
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
