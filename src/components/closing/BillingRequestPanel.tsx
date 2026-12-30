"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  FileCheck2,
  FilePlus2,
  Send,
  Upload,
} from "lucide-react";

interface BillingOverviewRow {
  vendorId: string;
  vendorName: string;
  businessRegNo: string;
  taxType: string;
  billingBasis: string;
  totalLineCount: number;
  paidLineCount: number;
  pendingLineCount: number;
  pendingReasons: string[];
  supportingEvidenceCount: number;
  taxInvoiceEvidenceCount: number;
  supplyAmount: number;
  vatAmount: number;
  totalAmount: number;
  status:
    | "IN_REVIEW"
    | "READY"
    | "REQUESTED"
    | "CHANGED_AFTER_REQUEST"
    | "INVOICE_VERIFIED";
  isPostIssuedReview: boolean;
  nextAction: string;
  latestRequest: {
    id: string;
    roundNo: number;
    status: string;
    isPostIssuedReview: boolean;
    supplyAmount: number;
    vatAmount: number;
    totalAmount: number;
    requestMessage: string;
    requestedBy: string;
    requestedAt: string;
    verifiedBy: string | null;
    verifiedAt: string | null;
    invoices: Array<{
      id: string;
      approvalNo: string;
      originalApprovalNo: string | null;
      issueDate: string;
      supplyAmount: number;
      vatAmount: number;
      totalAmount: number;
      evidenceId: string;
      warnings: string[];
    }>;
  } | null;
}

interface EvidenceRow {
  id: string;
  vendorId: string;
  yearMonth: string;
  kind: string;
  sortOrder: number;
  originalFileName: string;
  mimeType: string;
  pageCount: number;
  sha256: string;
}

const STATUS_LABEL: Record<BillingOverviewRow["status"], { text: string; cls: string }> = {
  IN_REVIEW: { text: "대조 중", cls: "bg-slate-100 text-slate-700" },
  READY: { text: "요청 가능", cls: "bg-indigo-100 text-indigo-800" },
  REQUESTED: { text: "요청함", cls: "bg-amber-100 text-amber-900" },
  CHANGED_AFTER_REQUEST: { text: "요청 후 변경", cls: "bg-rose-100 text-rose-800" },
  INVOICE_VERIFIED: { text: "계산서 확인됨", cls: "bg-emerald-100 text-emerald-800" },
};

const EVIDENCE_KIND_OPTIONS = [
  { value: "STATEMENT", label: "거래명세서" },
  { value: "USAGE_SUMMARY", label: "사용량 마감표" },
  { value: "SUB_EVIDENCE", label: "하위 증빙" },
  { value: "LEDGER", label: "관리대장" },
  { value: "TAX_INVOICE", label: "세금계산서" },
  { value: "OTHER", label: "기타" },
] as const;

function lastDayOfYearMonth(ym: string | null): string {
  if (!ym || !/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) return "";
  const [y, m] = ym.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ym}-${String(lastDay).padStart(2, "0")}`;
}

export function BillingRequestPanel({
  yearMonth,
  periodLocked,
  onChanged,
}: {
  yearMonth: string | null;
  periodLocked: boolean;
  onChanged?: () => void;
}) {
  const [rows, setRows] = useState<BillingOverviewRow[]>([]);
  const [evidences, setEvidences] = useState<EvidenceRow[]>([]);
  const [selectedVendorIds, setSelectedVendorIds] = useState<Record<string, boolean>>({});
  const [uploadKindByVendor, setUploadKindByVendor] = useState<Record<string, string>>({});
  const [expandedVendorId, setExpandedVendorId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [inlineNotice, setInlineNotice] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  // Invoice verification form state per requestId
  const [invForm, setInvForm] = useState<{
    requestId: string;
    approvalNo: string;
    originalApprovalNo: string;
    issueDate: string;
    supplyAmount: string;
    vatAmount: string;
    supplierBizNo: string;
    buyerAddress: string;
    evidenceId: string;
  } | null>(null);

  const load = useCallback(async () => {
    if (!yearMonth) {
      setRows([]);
      setEvidences([]);
      return;
    }
    const res = await fetch(
      `/api/billing-requests?yearMonth=${encodeURIComponent(yearMonth)}`,
      { cache: "no-store" }
    );
    if (!res.ok) return;
    const data = await res.json();
    setRows(data.vendors ?? []);
    setEvidences(data.evidences ?? []);
  }, [yearMonth]);

  useEffect(() => {
    setInlineNotice(null);
    setSelectedVendorIds({});
    setInvForm(null);
    void load();
  }, [load]);

  const readyRows = rows.filter(
    (r) =>
      r.status === "READY" ||
      (r.status === "CHANGED_AFTER_REQUEST" &&
        r.pendingLineCount === 0 &&
        r.supportingEvidenceCount >= 1)
  );
  const allVerified =
    Boolean(yearMonth) &&
    rows.length > 0 &&
    rows.some((r) => r.paidLineCount > 0 || r.latestRequest !== null) &&
    rows.every(
      (r) =>
        r.status === "INVOICE_VERIFIED" ||
        (r.pendingLineCount === 0 && r.paidLineCount === 0 && r.latestRequest === null)
    );

  const handleUploadEvidence = async (vendorId: string, file: File | undefined) => {
    if (!file || !yearMonth) return;
    setBusy(true);
    setInlineNotice(null);
    try {
      const fd = new FormData();
      fd.append("vendorId", vendorId);
      fd.append("yearMonth", yearMonth);
      fd.append("kind", uploadKindByVendor[vendorId] || "STATEMENT");
      fd.append("file", file);

      const res = await fetch("/api/evidence", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setInlineNotice({ type: "err", text: data.error || "증빙 업로드 실패" });
        return;
      }
      setInlineNotice({
        type: "ok",
        text: `증빙 첨부 완료 (${file.name}, ${data.evidence?.pageCount ?? 1}쪽)`,
      });
      await load();
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  const handleChangeEvidenceKind = async (evidenceId: string, kind: string) => {
    setBusy(true);
    setInlineNotice(null);
    try {
      const res = await fetch(`/api/evidence/${evidenceId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setInlineNotice({ type: "err", text: data.error || "증빙 종류 변경 실패" });
        return;
      }
      setInlineNotice({ type: "ok", text: "증빙 종류를 변경했습니다." });
      await load();
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteEvidence = async (evidenceId: string, fileName: string) => {
    setBusy(true);
    setInlineNotice(null);
    try {
      const res = await fetch(`/api/evidence/${evidenceId}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setInlineNotice({ type: "err", text: data.error || "증빙 삭제 실패" });
        return;
      }
      setInlineNotice({ type: "ok", text: `증빙(${fileName})을 삭제했습니다. 필요 시 다시 업로드할 수 있습니다.` });
      await load();
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  const handleIssueRequests = async (mode: "ALL_READY" | "SELECTED") => {
    const ids = Object.entries(selectedVendorIds)
      .filter(([, v]) => v)
      .map(([k]) => k);
    setBusy(true);
    setInlineNotice(null);
    try {
      const res = await fetch("/api/billing-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          mode === "ALL_READY"
            ? { yearMonth, allReady: true }
            : { yearMonth, vendorIds: ids }
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setInlineNotice({ type: "err", text: data.error || "발행 요청 생성 실패" });
        return;
      }
      setSelectedVendorIds({});
      setInlineNotice({
        type: "ok",
        text: `${data.requests?.length ?? 0}개 업체 세금계산서 발행 요청 기록 및 안내 문구를 생성했습니다.`,
      });
      await load();
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invForm) return;
    setBusy(true);
    setInlineNotice(null);
    try {
      const res = await fetch(`/api/billing-requests/${invForm.requestId}/verify-invoice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          approvalNo: invForm.approvalNo,
          originalApprovalNo: invForm.originalApprovalNo || null,
          issueDate: invForm.issueDate,
          supplyAmount: invForm.supplyAmount,
          vatAmount: invForm.vatAmount,
          supplierBizNo: invForm.supplierBizNo,
          buyerAddress: invForm.buyerAddress || null,
          evidenceId: invForm.evidenceId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setInlineNotice({ type: "err", text: data.error || "세금계산서 확인 실패" });
        return;
      }
      setInvForm(null);
      setInlineNotice({ type: "ok", text: "세금계산서 대조 및 증빙 연결이 완료되었습니다." });
      await load();
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {yearMonth
                ? `${yearMonth} 부자재 세금계산서 발행 요청 · 계산서 확인 · 증빙 묶음`
                : "부자재 세금계산서 발행 요청 · 계산서 확인 · 증빙 묶음 (회차 미선택)"}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              확인 필요 0줄 · 근거 증빙 1개 이상인 업체를 일괄 선택해 발행을 요청하고, 수령한 계산서를 확인한 뒤 증빙 PDF 한 묶음을 생성합니다.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || periodLocked || readyRows.length === 0}
              onClick={() => void handleIssueRequests("ALL_READY")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              요청 가능 업체 일괄 요청 ({readyRows.length}곳)
            </button>
            <button
              type="button"
              disabled={
                busy ||
                periodLocked ||
                Object.values(selectedVendorIds).filter(Boolean).length === 0
              }
              onClick={() => void handleIssueRequests("SELECTED")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
            >
              선택 업체 요청
            </button>
            {yearMonth && (
              <a
                href={`/api/billing-requests/bundle-pdf?yearMonth=${encodeURIComponent(yearMonth)}&preview=true`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" />
                증빙 묶음 미리보기 PDF
              </a>
            )}
            {yearMonth && allVerified && (
              <a
                href={`/api/billing-requests/bundle-pdf?yearMonth=${encodeURIComponent(yearMonth)}`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <FileCheck2 className="h-3.5 w-3.5" />
                최종 증빙 묶음 PDF 다운로드
              </a>
            )}
          </div>
        </div>

        {inlineNotice && (
          <div
            className={`mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${
              inlineNotice.type === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-rose-200 bg-rose-50 text-rose-900"
            }`}
          >
            {inlineNotice.type === "ok" ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            )}
            <span>{inlineNotice.text}</span>
          </div>
        )}
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
        <table className="min-w-full divide-y divide-slate-200 text-xs">
          <thead className="bg-slate-50 font-semibold text-slate-600">
            <tr>
              <th className="px-3 py-2.5 text-center">선택</th>
              <th className="px-3 py-2.5 text-left">업체명</th>
              <th className="px-3 py-2.5 text-right">청구 금액 (공급가 / 세액)</th>
              <th className="px-3 py-2.5 text-center">확인 필요 줄</th>
              <th className="px-3 py-2.5 text-center">증빙 / 계산서 파일</th>
              <th className="px-3 py-2.5 text-center">상태</th>
              <th className="px-3 py-2.5 text-left">다음 할 일</th>
              <th className="px-3 py-2.5 text-right">작업</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                  {yearMonth
                    ? `${yearMonth}에 업로드된 거래명세서 내역이 없습니다. 배분 원장 탭에서 거래명세서 엑셀을 먼저 업로드하세요.`
                    : "선택된 마감 회차가 없습니다. 먼저 상단에서 마감 회차를 추가·선택해 주세요."}
                </td>
              </tr>
            ) : (
              rows.map((r) => {
                const badge = STATUS_LABEL[r.status];
                const vendorEvs = evidences.filter((e) => e.vendorId === r.vendorId);
                const taxInvoiceEvs = vendorEvs.filter((e) => e.kind === "TAX_INVOICE");
                const isExpanded = expandedVendorId === r.vendorId;
                const canSelect =
                  !periodLocked &&
                  (r.status === "READY" ||
                    (r.status === "CHANGED_AFTER_REQUEST" &&
                      r.pendingLineCount === 0 &&
                      r.supportingEvidenceCount >= 1));

                return (
                  <React.Fragment key={r.vendorId}>
                    <tr className="hover:bg-slate-50/70">
                      <td className="px-3 py-2.5 text-center">
                        <input
                          type="checkbox"
                          disabled={!canSelect}
                          checked={Boolean(selectedVendorIds[r.vendorId])}
                          onChange={(e) =>
                            setSelectedVendorIds((prev) => ({
                              ...prev,
                              [r.vendorId]: e.target.checked,
                            }))
                          }
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-slate-900">{r.vendorName}</div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {r.businessRegNo} · {r.billingBasis}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono">
                        <div className="font-bold text-slate-900">
                          {Math.round(r.totalAmount).toLocaleString("ko-KR")}원
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {Math.round(r.supplyAmount).toLocaleString("ko-KR")} /{" "}
                          {Math.round(r.vatAmount).toLocaleString("ko-KR")}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <span
                          className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-bold ${
                            r.pendingLineCount > 0
                              ? "bg-amber-100 text-amber-900"
                              : "bg-emerald-50 text-emerald-700"
                          }`}
                        >
                          {r.pendingLineCount}줄
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-center font-mono text-[11px]">
                        근거 {r.supportingEvidenceCount} · 계산서 {r.taxInvoiceEvidenceCount}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <div className="inline-flex flex-col items-center gap-0.5">
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${badge.cls}`}>
                            {badge.text}
                            {r.latestRequest ? ` (${r.latestRequest.roundNo}차)` : ""}
                          </span>
                          {r.isPostIssuedReview && (
                            <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
                              사후 점검
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-slate-700">{r.nextAction}</td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <select
                            value={uploadKindByVendor[r.vendorId] || "STATEMENT"}
                            onChange={(e) =>
                              setUploadKindByVendor((prev) => ({
                                ...prev,
                                [r.vendorId]: e.target.value,
                              }))
                            }
                            disabled={periodLocked}
                            className="rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px]"
                          >
                            {EVIDENCE_KIND_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                          <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50">
                            <Upload className="h-3 w-3" />
                            증빙 첨부
                            <input
                              type="file"
                              accept=".pdf,.png,.jpg,.jpeg"
                              disabled={busy || periodLocked}
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                e.currentTarget.value = "";
                                void handleUploadEvidence(r.vendorId, f);
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedVendorId(isExpanded ? null : r.vendorId)
                            }
                            className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            {isExpanded ? "접기" : "상세·확인"}
                          </button>
                        </div>
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr className="bg-slate-50/80">
                        <td colSpan={8} className="space-y-3 px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="font-bold text-slate-700">첨부 증빙:</span>
                            {vendorEvs.length === 0 ? (
                              <span className="text-slate-400">없음</span>
                            ) : (
                              vendorEvs.map((ev) => (
                                <span
                                  key={ev.id}
                                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 font-medium text-indigo-700"
                                >
                                  <a
                                    href={`/api/evidence/${ev.id}/download`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 hover:underline"
                                  >
                                    <FilePlus2 className="h-3 w-3" />
                                    {ev.originalFileName} ({ev.pageCount}쪽)
                                  </a>
                                  <select
                                    aria-label={`${ev.originalFileName} 증빙 종류`}
                                    value={ev.kind}
                                    disabled={busy || periodLocked}
                                    onChange={(e) =>
                                      void handleChangeEvidenceKind(ev.id, e.target.value)
                                    }
                                    className="rounded border border-slate-200 bg-slate-50 px-1 py-0.5 text-[10px] text-slate-700"
                                  >
                                    {EVIDENCE_KIND_OPTIONS.map((opt) => (
                                      <option key={opt.value} value={opt.value}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>
                                  {!periodLocked && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        void handleDeleteEvidence(ev.id, ev.originalFileName)
                                      }
                                      className="rounded px-1 text-[10px] font-bold text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                                      title="증빙 삭제"
                                    >
                                      삭제
                                    </button>
                                  )}
                                </span>
                              ))
                            )}
                          </div>

                          {r.latestRequest && (
                            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                              <div className="rounded-lg border border-slate-200 bg-white p-3">
                                <div className="mb-1.5 flex items-center justify-between">
                                  <span className="text-[11px] font-bold text-slate-800">
                                    발행 요청 문구 ({r.latestRequest.roundNo}차)
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      void navigator.clipboard?.writeText(
                                        r.latestRequest!.requestMessage
                                      );
                                      setInlineNotice({
                                        type: "ok",
                                        text: `${r.vendorName} 요청 문구를 클립보드에 복사했습니다.`,
                                      });
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                                  >
                                    <Copy className="h-3 w-3" />
                                    문구 복사
                                  </button>
                                </div>
                                <pre className="whitespace-pre-wrap rounded bg-slate-50 p-2 font-mono text-[11px] text-slate-700">
                                  {r.latestRequest.requestMessage}
                                </pre>
                              </div>

                              <div className="rounded-lg border border-slate-200 bg-white p-3">
                                <div className="mb-2 flex items-center justify-between">
                                  <span className="text-[11px] font-bold text-slate-800">
                                    수령 세금계산서 확인
                                  </span>
                                  {r.status === "REQUESTED" && !periodLocked && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setInvForm({
                                          requestId: r.latestRequest!.id,
                                          approvalNo: "",
                                          originalApprovalNo: "",
                                          issueDate: lastDayOfYearMonth(yearMonth),
                                          supplyAmount: String(Math.round(r.latestRequest!.supplyAmount)),
                                          vatAmount: String(Math.round(r.latestRequest!.vatAmount)),
                                          supplierBizNo: r.businessRegNo,
                                          buyerAddress: "",
                                          evidenceId: taxInvoiceEvs[0]?.id ?? "",
                                        })
                                      }
                                      className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700"
                                    >
                                      계산서 확인 입력
                                    </button>
                                  )}
                                </div>

                                {r.latestRequest.invoices.length > 0 && (
                                  <div className="mb-2 space-y-1">
                                    {r.latestRequest.invoices.map((inv) => (
                                      <div
                                        key={inv.id}
                                        className="rounded border border-emerald-200 bg-emerald-50/60 p-2 text-[11px]"
                                      >
                                        <div className="font-mono font-semibold text-emerald-900">
                                          승인번호: {inv.approvalNo} ({inv.issueDate}) ·{" "}
                                          {Math.round(inv.totalAmount).toLocaleString("ko-KR")}원
                                        </div>
                                        {inv.warnings.map((w, wi) => (
                                          <div key={wi} className="mt-0.5 text-sky-800">
                                            안내: {w}
                                          </div>
                                        ))}
                                      </div>
                                    ))}
                                  </div>
                                )}

                                {invForm && invForm.requestId === r.latestRequest.id && (
                                  <form onSubmit={handleVerifyInvoice} className="space-y-2 text-[11px]">
                                    <div className="grid grid-cols-2 gap-2">
                                      <input
                                        type="text"
                                        required
                                        placeholder="승인번호 (필수)"
                                        value={invForm.approvalNo}
                                        onChange={(e) =>
                                          setInvForm({ ...invForm, approvalNo: e.target.value })
                                        }
                                        className="rounded border border-slate-300 px-2 py-1"
                                      />
                                      <input
                                        type="date"
                                        required
                                        value={invForm.issueDate}
                                        onChange={(e) =>
                                          setInvForm({ ...invForm, issueDate: e.target.value })
                                        }
                                        className="rounded border border-slate-300 px-2 py-1"
                                      />
                                      <input
                                        type="number"
                                        required
                                        placeholder="공급가액"
                                        value={invForm.supplyAmount}
                                        onChange={(e) =>
                                          setInvForm({ ...invForm, supplyAmount: e.target.value })
                                        }
                                        className="rounded border border-slate-300 px-2 py-1"
                                      />
                                      <input
                                        type="number"
                                        required
                                        placeholder="세액"
                                        value={invForm.vatAmount}
                                        onChange={(e) =>
                                          setInvForm({ ...invForm, vatAmount: e.target.value })
                                        }
                                        className="rounded border border-slate-300 px-2 py-1"
                                      />
                                      <input
                                        type="text"
                                        required
                                        placeholder="공급자 사업자번호"
                                        value={invForm.supplierBizNo}
                                        onChange={(e) =>
                                          setInvForm({ ...invForm, supplierBizNo: e.target.value })
                                        }
                                        className="rounded border border-slate-300 px-2 py-1"
                                      />
                                      <input
                                        type="text"
                                        placeholder="원 승인번호 (수정계산서 시)"
                                        value={invForm.originalApprovalNo}
                                        onChange={(e) =>
                                          setInvForm({
                                            ...invForm,
                                            originalApprovalNo: e.target.value,
                                          })
                                        }
                                        className="rounded border border-slate-300 px-2 py-1"
                                      />
                                    </div>
                                    <input
                                      type="text"
                                      placeholder="공급받는자 주소 (선택 — 구 주소 기재 시 안내)"
                                      value={invForm.buyerAddress}
                                      onChange={(e) =>
                                        setInvForm({ ...invForm, buyerAddress: e.target.value })
                                      }
                                      className="w-full rounded border border-slate-300 px-2 py-1"
                                    />
                                    <select
                                      required
                                      value={invForm.evidenceId}
                                      onChange={(e) =>
                                        setInvForm({ ...invForm, evidenceId: e.target.value })
                                      }
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1"
                                    >
                                      <option value="">연결할 세금계산서 증빙 파일 선택...</option>
                                      {taxInvoiceEvs.map((ev) => (
                                        <option key={ev.id} value={ev.id}>
                                          {ev.originalFileName} ({ev.pageCount}쪽)
                                        </option>
                                      ))}
                                    </select>
                                    <div className="flex justify-end gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => setInvForm(null)}
                                        className="rounded border border-slate-300 px-2.5 py-1 font-semibold text-slate-600"
                                      >
                                        취소
                                      </button>
                                      <button
                                        type="submit"
                                        disabled={busy}
                                        className="rounded bg-emerald-600 px-3 py-1 font-semibold text-white hover:bg-emerald-700"
                                      >
                                        확인 완료
                                      </button>
                                    </div>
                                  </form>
                                )}
                              </div>
                            </div>
                          )}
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
