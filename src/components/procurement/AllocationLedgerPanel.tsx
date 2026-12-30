"use client";

import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  Download,
  GitCompareArrows,
  Play,
  Upload,
  XCircle,
} from "lucide-react";
import type { PurchaseOrderView } from "./types";

export interface AllocationItemView {
  id: string;
  yearMonth: string;
  statementQty: string | number;
  conversionFactor: string | number;
  poUnitQty: string | number;
  poUnitPriceSnapshot: string | number | null;
  billedPoUnitPrice: string | number;
  unitPriceMatched: boolean;
  allocatedSupplyAmount: number;
  status: "AUTO" | "PROPOSED" | "CONFIRMED" | "REJECTED";
  matchScore: number;
  reasons: string[];
  explanation: string | null;
  remainingQtyAction?: string | null;
  statementLine: {
    id: string;
    vendorId: string | null;
    vendorNameRaw: string;
    standardItemName: string | null;
    rawItemName: string;
    unit: string;
    billedQty: string | number;
    billedUnitPrice: string | number;
    paymentType: "PAID" | "FREE";
    unitPriceBlank?: boolean;
    statement?: {
      vendor?: {
        billingBasis?: "DELIVERY" | "USAGE" | "REBILL" | "PASS_THROUGH" | "GOODS";
      } | null;
    };
  };
  poLine: {
    id: string;
    lineCode: string;
    itemName: string;
    unit: string;
    orderQty: string | number;
    unitPrice: string | number;
    closedShortageQty: string | number;
    sourceSheetName: string | null;
    sourceRowNumber: number | null;
    sourceClosingTag: string | null;
    order: { poNumber: string; orderDate: string };
  } | null;
}

const REASON_LABELS: Record<string, string> = {
  EXACT_SINGLE_MATCH: "단일 발주 일치",
  EXACT_SPLIT_MATCH: "복수 발주 분할 일치",
  QTY_PRICE_UNIQUE: "수량·단가 1:1 유일 일치",
  SPLIT_DELIVERY_PROPOSAL: "분할 납품 합산 제안",
  REMAINING_QTY_DECISION_NEEDED: "잔량 종료·유지 선택 필요",
  UNIT_CONVERTED_MATCH: "단위 환산 일치",
  VENDOR_ALIAS_MATCH: "업체 별칭 일치",
  UNIT_PRICE_MISMATCH: "발주 단가 불일치",
  ITEM_MASTER_MISMATCH: "품목 기준정보 충돌",
  AMBIGUOUS_MULTIPLE_PO_LINES: "복수 발주 경합",
  ALREADY_CLOSED_PO_REBILL: "기마감 재청구 의심",
  YIELD_OR_PARTIAL_VARIANCE: "수율/초과 차이",
  USAGE_BASIS_CANDIDATE: "사용량 기준 청구",
  BASIS_AMOUNT_CHECK: "기준 금액 확인",
  BLANK_UNIT_PRICE: "단가 공란 (무상 확인)",
  FREE_BUNDLED_ITEM: "무상 동봉(0원)",
  UNMATCHED_STATEMENT_LINE: "대응 발주 없음",
};

function fmtWon(n: number): string {
  return `${Math.round(n).toLocaleString("ko-KR")}원`;
}

export function AllocationLedgerPanel({
  yearMonth,
  allocations,
  orders,
  onChanged,
  onNotify,
}: {
  yearMonth: string | null;
  allocations: AllocationItemView[];
  orders: PurchaseOrderView[];
  onChanged: () => Promise<void>;
  onNotify: (msg: { type: "ok" | "err"; text: string }) => void;
}) {
  const [statusFilter, setStatusFilter] = useState<
    "ALL" | "PROPOSED" | "AUTO" | "CONFIRMED" | "REJECTED"
  >("ALL");
  const [busy, setBusy] = useState(false);
  const [closeShortageMap, setCloseShortageMap] = useState<Record<string, boolean>>({});
  const [overridePoLineMap, setOverridePoLineMap] = useState<Record<string, string>>({});
  const [overLimitMap, setOverLimitMap] = useState<
    Record<string, { message: string; remainingQty: number; requestedQty: number }>
  >({});
  const [overrideReasonMap, setOverrideReasonMap] = useState<Record<string, string>>({});
  const [removedLinesNotice, setRemovedLinesNotice] = useState<
    Array<{
      id: string;
      vendorNameRaw: string;
      rawItemName: string;
      billedQty: number;
      billedSupplyAmount: number;
      hadConfirmedAllocation: boolean;
    }>
  >([]);

  const counts = useMemo(() => {
    const c = { ALL: allocations.length, PROPOSED: 0, AUTO: 0, CONFIRMED: 0, REJECTED: 0 };
    for (const a of allocations) c[a.status] += 1;
    return c;
  }, [allocations]);

  const confirmedSupply = useMemo(
    () =>
      allocations
        .filter((a) => a.status === "AUTO" || a.status === "CONFIRMED")
        .reduce((s, a) => s + a.allocatedSupplyAmount, 0),
    [allocations]
  );

  const visible = useMemo(
    () =>
      statusFilter === "ALL"
        ? allocations
        : allocations.filter((a) => a.status === statusFilter),
    [allocations, statusFilter]
  );

  async function handleUploadStatement(file: File | undefined) {
    if (!file) return;
    if (!yearMonth) {
      onNotify({ type: "err", text: "먼저 상단에서 마감 회차를 추가·선택해 주세요." });
      return;
    }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("yearMonth", yearMonth);
      fd.append("autoAllocate", "true");
      const res = await fetch("/api/statements", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ type: "err", text: data.error || "명세서 업로드 실패" });
        return;
      }
      if (Array.isArray(data.ingested?.removedLines) && data.ingested.removedLines.length > 0) {
        setRemovedLinesNotice(data.ingested.removedLines);
      } else {
        setRemovedLinesNotice([]);
      }
      const preservedPart =
        data.ingested?.preservedCount > 0
          ? ` (기존 유지 ${data.ingested.preservedCount}행)`
          : "";
      onNotify({
        type: "ok",
        text: `${yearMonth} 명세서 ${data.ingested.lineCount}행 적재${preservedPart} 및 배분 완료 (자동 확정 ${data.allocation?.autoCount ?? 0}건 / 검토 대기 ${data.allocation?.proposedCount ?? 0}건)`,
      });
      await onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleRerunAllocation() {
    if (!yearMonth) {
      onNotify({ type: "err", text: "먼저 상단에서 마감 회차를 추가·선택해 주세요." });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/allocations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run", yearMonth }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ type: "err", text: data.error || "배분 재실행 실패" });
        return;
      }
      onNotify({
        type: "ok",
        text: `배분 재실행 완료: 자동 확정 ${data.summary.autoCount}건 · 검토 제안 ${data.summary.proposedCount}건`,
      });
      await onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleDecision(
    alloc: AllocationItemView,
    decision: "CONFIRM" | "REJECT",
    opts?: {
      overrideReason?: string;
      remainingAction?: "CLOSE" | "KEEP";
      paymentTypeDecision?: "FREE" | "PAID";
    }
  ) {
    setBusy(true);
    try {
      const overridePo = overridePoLineMap[alloc.id];
      const trimmedReason = opts?.overrideReason?.trim() || "";
      const res = await fetch("/api/allocations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "decide",
          allocationId: alloc.id,
          decision,
          ...(overridePo !== undefined
            ? { poLineId: overridePo || null }
            : {}),
          closeRemainingShortage:
            opts?.remainingAction === "CLOSE" || Boolean(closeShortageMap[alloc.id]),
          ...(opts?.remainingAction ? { remainingAction: opts.remainingAction } : {}),
          ...(opts?.paymentTypeDecision
            ? { paymentTypeDecision: opts.paymentTypeDecision }
            : {}),
          ...(trimmedReason ? { overrideReason: trimmedReason } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 409 && data.code === "ALLOCATION_OVER_LIMIT") {
          setOverLimitMap((prev) => ({
            ...prev,
            [alloc.id]: {
              message: data.error || "발주 잔량을 초과했습니다. 초과 사유를 입력한 뒤 재확정하세요.",
              remainingQty: Number(data.remainingQty ?? 0),
              requestedQty: Number(data.requestedQty ?? 0),
            },
          }));
          return;
        }
        onNotify({ type: "err", text: data.error || "배분 판정 저장 실패" });
        return;
      }
      setOverLimitMap((prev) => {
        const next = { ...prev };
        delete next[alloc.id];
        return next;
      });
      setOverrideReasonMap((prev) => {
        const next = { ...prev };
        delete next[alloc.id];
        return next;
      });
      onNotify({
        type: "ok",
        text: `${alloc.statementLine.vendorNameRaw} / ${
          alloc.statementLine.standardItemName ?? alloc.statementLine.rawItemName
        } → ${decision === "CONFIRM" ? "확정" : "거절"} 완료`,
      });
      await onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleWritebackExcel(file: File | undefined) {
    if (!file) return;
    if (!yearMonth) {
      onNotify({ type: "err", text: "먼저 상단에서 마감 회차를 추가·선택해 주세요." });
      return;
    }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("yearMonth", yearMonth);
      const res = await fetch("/api/allocations/writeback-excel", {
        method: "POST",
        body: fd,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        onNotify({ type: "err", text: err.error || "엑셀 마감태그 역기입 실패" });
        return;
      }
      const stamped = res.headers.get("X-Stamped-Row-Count") ?? "0";
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `부자재_발주리스트_${yearMonth}_마감태그반영.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify({
        type: "ok",
        text: `원천 발주 엑셀 역기입 다운로드 완료 (마감태그 ${stamped}행 반영 + 배분검토 시트 첨부)`,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-start gap-2.5">
          <GitCompareArrows className="mt-0.5 h-5 w-5 text-indigo-600" />
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              배분 원장 (발주 ↔ 거래명세서 N:M 매칭 · ADR-001)
            </h3>
            <p className="text-xs text-slate-500">
              확실한 일치만 자동 배분(AUTO)하며, 단가 차이·복수 후보·기마감 재청구·사용량 기준은 검토 대기(PROPOSED)로 분리합니다.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white ${
              !yearMonth || busy
                ? "cursor-not-allowed bg-indigo-400 opacity-60"
                : "cursor-pointer bg-indigo-600 hover:bg-indigo-700"
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>
              {yearMonth
                ? `${yearMonth} 명세서 엑셀 업로드 & 자동배분`
                : "회차 선택 후 명세서 업로드"}
            </span>
            <input
              type="file"
              accept=".xlsx"
              className="hidden"
              disabled={busy || !yearMonth}
              onChange={(e) => {
                handleUploadStatement(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>

          <button
            type="button"
            disabled={busy || !yearMonth}
            onClick={handleRerunAllocation}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            배분 재실행
          </button>

          <label
            className={`inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 ${
              !yearMonth || busy || allocations.length === 0
                ? "cursor-not-allowed opacity-60"
                : "cursor-pointer hover:bg-emerald-100"
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            <span>원천 발주엑셀 마감태그 역기입 (.xlsx)</span>
            <input
              type="file"
              accept=".xlsx"
              className="hidden"
              disabled={busy || !yearMonth || allocations.length === 0}
              onChange={(e) => {
                handleWritebackExcel(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      </div>

      {!yearMonth && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900">
          선택된 마감 회차가 없습니다. 먼저 상단에서 마감 회차를 추가·선택한 뒤 명세서를 업로드해 주세요.
        </div>
      )}

      {/* Filter & Summary Pills */}
      {removedLinesNotice.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold">
              재업로드에서 빠진 줄 {removedLinesNotice.length}건 확인 필요
            </span>
            <button
              type="button"
              onClick={() => setRemovedLinesNotice([])}
              className="rounded border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
            >
              확인 완료
            </button>
          </div>
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[11px]">
            {removedLinesNotice.map((r) => (
              <li key={r.id}>
                {r.vendorNameRaw} · {r.rawItemName} ({r.billedQty.toLocaleString()} /{" "}
                {fmtWon(Number(r.billedSupplyAmount))})
                {r.hadConfirmedAllocation ? " — 기존 확정/거절 이력 있음" : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["ALL", `전체 (${counts.ALL})`],
              ["PROPOSED", `검토 대기 (${counts.PROPOSED})`],
              ["AUTO", `자동 확정 (${counts.AUTO})`],
              ["CONFIRMED", `수동 확정 (${counts.CONFIRMED})`],
              ["REJECTED", `거절 (${counts.REJECTED})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              className={`rounded-full px-3 py-1 font-semibold ${
                statusFilter === key
                  ? "bg-indigo-600 text-white"
                  : "bg-white text-slate-700 hover:bg-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="font-semibold text-slate-800">
          확정(AUTO+CONFIRMED) 공급가액 합계:{" "}
          <span className="font-mono text-indigo-700">{fmtWon(confirmedSupply)}</span>
        </div>
      </div>

      {/* Allocation Ledger Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
        <table className="min-w-full divide-y divide-slate-200 text-xs">
          <thead className="bg-slate-50 font-semibold text-slate-600">
            <tr>
              <th className="px-3 py-2.5 text-center">상태</th>
              <th className="px-3 py-2.5 text-left">업체 / 청구기준</th>
              <th className="px-3 py-2.5 text-left">명세서 품목 · 청구수량</th>
              <th className="px-3 py-2.5 text-left">연결 발주 줄 (환산수량)</th>
              <th className="px-3 py-2.5 text-right">단가 비교 (발주 vs 환산)</th>
              <th className="px-3 py-2.5 text-right">배분 공급가액</th>
              <th className="px-3 py-2.5 text-left">판정 근거</th>
              <th className="px-3 py-2.5 text-center">검토 처리</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                  {yearMonth
                    ? `${yearMonth}월 배분 기록이 없습니다. 상단에서 명세서 엑셀(예: 11월_부자재_리스트.xlsx)을 업로드해 주세요.`
                    : "먼저 상단에서 마감 회차를 추가·선택해 주세요."}
                </td>
              </tr>
            ) : (
              visible.map((a) => {
                const basis = a.statementLine.statement?.vendor?.billingBasis ?? "DELIVERY";
                const vendorPoLines = orders
                  .filter(
                    (o) =>
                      o.vendorId === a.statementLine.vendorId ||
                      o.vendor.name === a.statementLine.vendorNameRaw
                  )
                  .flatMap((o) =>
                    o.lines.map((l) => ({
                      id: l.id,
                      label: `${o.poNumber} | ${l.itemName} (잔량 ${l.remainingQty}/${l.orderQty} ${l.unit}, ${Number(l.unitPrice).toLocaleString()}원)`,
                    }))
                  );

                const overLimit = overLimitMap[a.id];
                return (
                  <React.Fragment key={a.id}>
                    <tr className="hover:bg-slate-50/70">
                    <td className="px-3 py-2.5 text-center">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                          a.status === "AUTO"
                            ? "bg-emerald-50 text-emerald-700"
                            : a.status === "CONFIRMED"
                            ? "bg-indigo-50 text-indigo-700"
                            : a.status === "REJECTED"
                            ? "bg-slate-200 text-slate-500 line-through"
                            : "bg-amber-100 text-amber-900"
                        }`}
                      >
                        {a.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-slate-900">
                        {a.statementLine.vendorNameRaw}
                      </div>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                        {basis === "USAGE"
                          ? "사용량 기준"
                          : basis === "PASS_THROUGH"
                          ? "하위 증빙 기준"
                          : basis === "GOODS"
                          ? "상품 기준"
                          : basis === "REBILL"
                          ? "재청구 대조"
                          : "납품 기준"}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-900">
                        {a.statementLine.standardItemName ?? a.statementLine.rawItemName}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {Number(a.statementQty).toLocaleString()} {a.statementLine.unit} ×{" "}
                        {Number(a.statementLine.billedUnitPrice).toLocaleString()}원
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      {a.status === "PROPOSED" ? (
                        <div className="space-y-1">
                          <select
                            value={overridePoLineMap[a.id] ?? a.poLine?.id ?? ""}
                            onChange={(e) =>
                              setOverridePoLineMap((prev) => ({
                                ...prev,
                                [a.id]: e.target.value,
                              }))
                            }
                            className="w-56 rounded border border-slate-300 px-1.5 py-1 text-[11px]"
                          >
                            <option value="">(연결 발주 없음 / 발주외 확정)</option>
                            {vendorPoLines.map((pl) => (
                              <option key={pl.id} value={pl.id}>
                                {pl.label}
                              </option>
                            ))}
                          </select>
                          {Number(a.conversionFactor) !== 1 && (
                            <div className="text-[10px] font-semibold text-indigo-700">
                              환산: {Number(a.poUnitQty).toLocaleString()} (×{Number(a.conversionFactor)})
                            </div>
                          )}
                        </div>
                      ) : a.poLine ? (
                        <div>
                          <div className="font-mono font-semibold text-indigo-700">
                            {a.poLine.order.poNumber}
                            {a.poLine.sourceRowNumber
                              ? ` (엑셀 ${a.poLine.sourceRowNumber}행)`
                              : ""}
                          </div>
                          <div className="text-[11px] text-slate-600">
                            환산 {Number(a.poUnitQty).toLocaleString()} {a.poLine.unit}
                            {Number(a.conversionFactor) !== 1
                              ? ` (1:${Number(a.conversionFactor)})`
                              : ""}
                          </div>
                        </div>
                      ) : (
                        <span className="text-slate-400">발주 연결 없음</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      {a.poUnitPriceSnapshot != null ? (
                        <div
                          className={
                            a.unitPriceMatched
                              ? "text-slate-700"
                              : "font-bold text-rose-600"
                          }
                        >
                          {Number(a.poUnitPriceSnapshot).toLocaleString()} vs{" "}
                          {Number(a.billedPoUnitPrice).toLocaleString()}
                        </div>
                      ) : (
                        <span className="text-slate-400">
                          {Number(a.billedPoUnitPrice).toLocaleString()}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold text-slate-900">
                      {fmtWon(a.allocatedSupplyAmount)}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {a.reasons.map((rc) => (
                          <span
                            key={rc}
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              rc === "UNIT_PRICE_MISMATCH" ||
                              rc === "ALREADY_CLOSED_PO_REBILL" ||
                              rc === "ITEM_MASTER_MISMATCH"
                                ? "bg-rose-100 text-rose-800"
                                : rc === "EXACT_SINGLE_MATCH" ||
                                  rc === "EXACT_SPLIT_MATCH" ||
                                  rc === "QTY_PRICE_UNIQUE" ||
                                  rc === "VENDOR_ALIAS_MATCH" ||
                                  rc === "UNIT_CONVERTED_MATCH" ||
                                  rc === "FREE_BUNDLED_ITEM"
                                ? "bg-emerald-50 text-emerald-700"
                                : "bg-amber-100 text-amber-900"
                            }`}
                          >
                            {REASON_LABELS[rc] ?? rc}
                          </span>
                        ))}
                      </div>
                      {a.explanation && (
                        <div className="mt-0.5 max-w-64 text-[11px] text-slate-500">
                          {a.explanation}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      {a.status === "PROPOSED" ? (
                        <div className="space-y-1">
                          {a.reasons.includes("BLANK_UNIT_PRICE") ? (
                            <div className="flex flex-wrap items-center justify-center gap-1">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleDecision(a, "CONFIRM", {
                                    paymentTypeDecision: "FREE",
                                  })
                                }
                                className="whitespace-nowrap rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                              >
                                무상 확정(0원)
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleDecision(a, "CONFIRM", {
                                    paymentTypeDecision: "PAID",
                                  })
                                }
                                className="whitespace-nowrap rounded bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700"
                              >
                                유상 확정
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleDecision(a, "REJECT")}
                                className="whitespace-nowrap rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                              >
                                거절
                              </button>
                            </div>
                          ) : a.reasons.includes("REMAINING_QTY_DECISION_NEEDED") ? (
                            <div className="flex flex-wrap items-center justify-center gap-1">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleDecision(a, "CONFIRM", {
                                    remainingAction: "CLOSE",
                                  })
                                }
                                className="whitespace-nowrap rounded bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700"
                              >
                                잔량 종료 확정
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleDecision(a, "CONFIRM", {
                                    remainingAction: "KEEP",
                                  })
                                }
                                className="whitespace-nowrap rounded border border-indigo-300 bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100"
                              >
                                잔량 유지 확정
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleDecision(a, "REJECT")}
                                className="whitespace-nowrap rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                              >
                                거절
                              </button>
                            </div>
                          ) : (
                            <>
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleDecision(a, "CONFIRM")}
                                  className="inline-flex items-center gap-0.5 whitespace-nowrap rounded bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700"
                                >
                                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                                  확정
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleDecision(a, "REJECT")}
                                  className="inline-flex items-center gap-0.5 whitespace-nowrap rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                                >
                                  <XCircle className="h-3 w-3 shrink-0" />
                                  거절
                                </button>
                              </div>
                              {(overridePoLineMap[a.id] ?? a.poLine?.id) && (
                                <label className="inline-flex items-center gap-1 text-[10px] text-slate-600">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(closeShortageMap[a.id])}
                                    onChange={(e) =>
                                      setCloseShortageMap((prev) => ({
                                        ...prev,
                                        [a.id]: e.target.checked,
                                      }))
                                    }
                                  />
                                  잔량 종결
                                </label>
                              )}
                            </>
                          )}
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-400">
                          {a.remainingQtyAction === "CLOSE"
                            ? "처리완료(잔량종료)"
                            : a.remainingQtyAction === "KEEP"
                            ? "처리완료(잔량유지)"
                            : "처리완료"}
                        </span>
                      )}
                    </td>
                  </tr>
                  {overLimit && (
                    <tr className="bg-amber-50/80">
                      <td colSpan={8} className="px-4 py-2.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-amber-950">
                          <span className="font-semibold text-rose-700">{overLimit.message}</span>
                          <input
                            type="text"
                            placeholder="발주 잔량 초과 확정 사유 입력 (필수)"
                            value={overrideReasonMap[a.id] ?? ""}
                            onChange={(e) =>
                              setOverrideReasonMap((prev) => ({
                                ...prev,
                                [a.id]: e.target.value,
                              }))
                            }
                            className="min-w-64 flex-1 rounded border border-amber-300 bg-white px-2.5 py-1 text-xs text-slate-800"
                          />
                          <button
                            type="button"
                            disabled={busy || !(overrideReasonMap[a.id] ?? "").trim()}
                            onClick={() =>
                              handleDecision(a, "CONFIRM", {
                                overrideReason: overrideReasonMap[a.id],
                              })
                            }
                            className="rounded bg-amber-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                          >
                            사유 포함 재확정
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setOverLimitMap((prev) => {
                                const next = { ...prev };
                                delete next[a.id];
                                return next;
                              })
                            }
                            className="rounded border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                          >
                            취소
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
