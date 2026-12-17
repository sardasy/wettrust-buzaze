"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Play,
  Plus,
  RefreshCw,
  Upload,
} from "lucide-react";

import { ErpDraftModal } from "./closing/ErpDraftModal";
import { M7WorkbenchPanel } from "./m7/M7WorkbenchPanel";
import { PurchaseOrderPanel } from "./procurement/PurchaseOrderPanel";
import { AllocationLedgerPanel, type AllocationItemView } from "./procurement/AllocationLedgerPanel";
import { ConfirmationReplyPanel } from "./procurement/ConfirmationReplyPanel";
import { OverdueUnrepliedPanel } from "./procurement/OverdueUnrepliedPanel";
import { ExceptionReceiptPanel } from "./procurement/ExceptionReceiptPanel";
import type {
  ConfirmationView,
  ExceptionReceiptView,
  OverdueOrderView,
  ProcurementMasterItem,
  PurchaseOrderView,
} from "./procurement/types";

interface PeriodListItem {
  id: string;
  yearMonth: string;
  title: string;
  status: string;
  ecountAsOf: string | null;
  ecountFileName: string | null;
  ecountTemplateVersion: string | null;
  hometaxAsOf: string | null;
  hometaxFileName: string | null;
  internalFileName: string | null;
  reconciledAt: string | null;
  _count: {
    internalLines: number;
    ecountLines: number;
    hometaxInvoices: number;
    reconciliationResults: number;
    exceptions: number;
  };
}

interface VendorItem {
  id: string;
  code: string | null;
  name: string;
  legalName: string | null;
  businessRegNo: string;
  taxType: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
  bankName: string | null;
  accountNo: string | null;
}

interface ReconciliationRow {
  id: string;
  vendorName: string;
  businessRegNo: string | null;
  taxType: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
  internalSupply: number;
  internalVat: number;
  internalTotal: number;
  ecountSupply: number;
  ecountVat: number;
  ecountTotal: number;
  hometaxSupply: number;
  hometaxVat: number;
  hometaxTotal: number;
  diffEcountVsHometax: number;
  diffInternalVsEcount: number;
  diffInternalVsHometax: number;
  status: "MATCHED" | "EXCEPTION";
}

interface ExceptionItem {
  id: string;
  vendorName: string;
  businessRegNo: string | null;
  code: string;
  severity: "ERROR" | "WARNING" | "INFO";
  message: string;
  amountDiff: number;
}

interface ExclusionLogItem {
  id: string;
  sourceType: string;
  vendorName: string;
  itemName: string;
  quantity: string | number;
  supplyAmount: number;
  reasonCode: string;
  reasonText: string;
  evidenceNote: string | null;
  sourceRef: string | null;
}

interface InternalLineItem {
  id: string;
  vendorNameRaw: string;
  category: string;
  standardItemName: string | null;
  itemName: string;
  spec: string;
  quantity: string | number;
  unitPrice: string | number;
  supplyAmount: number;
  vatAmount: number;
  totalAmount: number;
  taxType: string;
  paymentType: "PAID" | "FREE";
  note: string | null;
  vendor?: { name: string } | null;
}

interface PeriodDetail extends PeriodListItem {
  internalLines: InternalLineItem[];
  ecountLines: { id: string }[];
  hometaxInvoices: { id: string }[];
  reconciliationResults: ReconciliationRow[];
  exceptions: ExceptionItem[];
  exclusionLogs: ExclusionLogItem[];
}

function fmtWon(n: number): string {
  return `${Math.round(n).toLocaleString("ko-KR")}원`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "-";
  return new Date(iso).toLocaleString("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

type TabKey =
  | "orders"
  | "allocations"
  | "confirmations"
  | "overdue"
  | "exceptionReceipts"
  | "reconcile"
  | "exceptions"
  | "draft"
  | "exclusions"
  | "master"
  | "m7";

export function ClosingWorkbench() {
  const [periods, setPeriods] = useState<PeriodListItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [detail, setDetail] = useState<PeriodDetail | null>(null);
  const [vendors, setVendors] = useState<VendorItem[]>([]);
  const [items, setItems] = useState<ProcurementMasterItem[]>([]);
  const [orders, setOrders] = useState<PurchaseOrderView[]>([]);
  const [allocations, setAllocations] = useState<AllocationItemView[]>([]);
  const [confirmations, setConfirmations] = useState<ConfirmationView[]>([]);
  const [overdueOrders, setOverdueOrders] = useState<OverdueOrderView[]>([]);
  const [overdueRefDate, setOverdueRefDate] = useState<string>(
    new Date().toISOString().slice(0, 10)
  );
  const [exceptionReceipts, setExceptionReceipts] = useState<ExceptionReceiptView[]>([]);
  const [activeTab, setActiveTab] = useState<TabKey>("orders");
  const [loading, setLoading] = useState(false);
  const [showErpDraft, setShowErpDraft] = useState(false);
  const [message, setMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [newYearMonth, setNewYearMonth] = useState("2026-12");
  const [newVendor, setNewVendor] = useState({
    name: "",
    legalName: "",
    businessRegNo: "",
    taxType: "TAXABLE" as "TAXABLE" | "ZERO_RATED" | "EXEMPT",
  });

  const loadPeriods = useCallback(async () => {
    const res = await fetch("/api/closing/periods");
    const data = await res.json();
    const list: PeriodListItem[] = data.periods ?? [];
    setPeriods(list);
    setSelectedId((prev) => {
      if (prev) return prev;
      const active =
        list.find((p) => p.status === "RECONCILED" || p._count.internalLines > 0) ??
        list[0];
      return active?.id || "";
    });
  }, []);

  const loadVendors = useCallback(async () => {
    const res = await fetch("/api/master/vendors");
    const data = await res.json();
    setVendors(data.vendors ?? []);
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    if (!id) return;
    const res = await fetch(`/api/closing/periods/${id}`);
    if (!res.ok) return;
    const data = await res.json();
    setDetail(data.period ?? null);
  }, []);

  const loadItems = useCallback(async () => {
    const res = await fetch("/api/master/items");
    if (!res.ok) return;
    const data = await res.json();
    setItems(data.items ?? []);
  }, []);

  const loadOrders = useCallback(async () => {
    const res = await fetch("/api/procurement/orders");
    if (!res.ok) return;
    const data = await res.json();
    setOrders(data.orders ?? []);
  }, []);

  const loadConfirmations = useCallback(async (yearMonth: string) => {
    const res = await fetch(`/api/procurement/confirmations?yearMonth=${encodeURIComponent(yearMonth)}`);
    if (!res.ok) return;
    const data = await res.json();
    setConfirmations(data.confirmations ?? []);
  }, []);

  const loadAllocations = useCallback(async (yearMonth: string) => {
    const res = await fetch(`/api/allocations?yearMonth=${encodeURIComponent(yearMonth)}`);
    if (!res.ok) return;
    const data = await res.json();
    setAllocations(data.allocations ?? []);
  }, []);

  const loadOverdue = useCallback(async (refDate: string) => {
    const res = await fetch(
      `/api/procurement/overdue?referenceDate=${encodeURIComponent(refDate)}`
    );
    if (!res.ok) return;
    const data = await res.json();
    setOverdueOrders(data.overdue ?? []);
  }, []);

  const loadExceptionReceipts = useCallback(async () => {
    const res = await fetch("/api/procurement/receipts?onlyExceptions=true");
    if (!res.ok) return;
    const data = await res.json();
    setExceptionReceipts(data.receipts ?? []);
  }, []);

  const refreshProcurement = useCallback(async () => {
    await Promise.all([
      loadVendors(),
      loadOrders(),
      loadOverdue(overdueRefDate),
      loadExceptionReceipts(),
      detail?.yearMonth ? loadConfirmations(detail.yearMonth) : Promise.resolve(),
      detail?.yearMonth ? loadAllocations(detail.yearMonth) : Promise.resolve(),
    ]);
  }, [loadVendors, loadOrders, loadOverdue, overdueRefDate, loadExceptionReceipts, detail?.yearMonth, loadConfirmations, loadAllocations]);

  useEffect(() => {
    loadPeriods();
    loadVendors();
    loadItems();
    loadOrders();
    loadExceptionReceipts();
  }, [loadPeriods, loadVendors, loadItems, loadOrders, loadExceptionReceipts]);

  useEffect(() => {
    loadOverdue(overdueRefDate);
  }, [overdueRefDate, loadOverdue]);

  useEffect(() => {
    if (selectedId) {
      loadDetail(selectedId);
    }
  }, [selectedId, loadDetail]);

  useEffect(() => {
    if (detail?.yearMonth) {
      loadConfirmations(detail.yearMonth);
      loadAllocations(detail.yearMonth);
    }
  }, [detail?.yearMonth, loadConfirmations, loadAllocations]);

  async function handleCreatePeriod(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    const res = await fetch("/api/closing/periods", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ yearMonth: newYearMonth }),
    });
    const data = await res.json();
    if (!res.ok) {
      setMessage({ type: "err", text: data.error || "회차 생성 실패" });
      return;
    }
    await loadPeriods();
    setSelectedId(data.period.id);
    setMessage({ type: "ok", text: `${data.period.yearMonth} 마감 회차가 준비되었습니다.` });
  }

  async function handleUpload(
    endpoint: "upload-internal" | "upload-ecount" | "upload-hometax",
    label: string,
    file: File | undefined
  ) {
    if (!file || !selectedId) return;
    setLoading(true);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/api/closing/periods/${selectedId}/${endpoint}`, {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        setMessage({ type: "err", text: data.error || `${label} 업로드 실패` });
      } else {
        setMessage({
          type: "ok",
          text: `${label} 업로드 완료 (${data.rowCount}건 반영)`,
        });
        await Promise.all([loadPeriods(), loadDetail(selectedId)]);
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleReconcile() {
    if (!selectedId) return;
    setLoading(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/closing/periods/${selectedId}/reconcile`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        setMessage({ type: "err", text: data.error || "3자 대사 실패" });
      } else {
        setMessage({
          type: "ok",
          text: `3자 대사 완료 — 업체 ${data.summary.vendorCount}곳 중 ${data.summary.matchedCount}곳 일치, 예외 ${data.summary.totalExceptions}건`,
        });
        await Promise.all([loadPeriods(), loadDetail(selectedId)]);
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleAddVendor(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    const res = await fetch("/api/master/vendors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(newVendor),
    });
    const data = await res.json();
    if (!res.ok) {
      setMessage({ type: "err", text: data.error || "업체 등록 실패" });
      return;
    }
    setNewVendor({ name: "", legalName: "", businessRegNo: "", taxType: "TAXABLE" });
    await loadVendors();
    setMessage({ type: "ok", text: `협력사 "${data.vendor.name}" 등록 완료` });
  }

  const results = detail?.reconciliationResults ?? [];
  const exceptions = detail?.exceptions ?? [];
  const exclusionLogs = detail?.exclusionLogs ?? [];
  const internalLines = detail?.internalLines ?? [];
  const paidLines = internalLines.filter((l) => l.paymentType === "PAID");
  const freeLines = internalLines.filter((l) => l.paymentType === "FREE");
  const blockingOrWarnCount = exceptions.filter(
    (e) => e.severity === "ERROR" || e.severity === "WARNING"
  ).length;
  const infoCount = exceptions.filter((e) => e.severity === "INFO").length;

  const matchedCount = results.filter((r) => r.status === "MATCHED").length;
  const totalInternal = results.reduce((s, r) => s + r.internalTotal, 0);
  const totalEcount = results.reduce((s, r) => s + r.ecountTotal, 0);
  const totalHometax = results.reduce((s, r) => s + r.hometaxTotal, 0);

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Header */}
      <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
            WETTRUST 부자재 소싱 · Slice 1 (F-14)
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            매입 마감 3자 대사 &amp; 기안용 리스트
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            내부 매입 명세 · ECOUNT 월 구매현황(ecount-adapter) · 홈택스 매입 전자세금계산서 대조
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 shadow-xs"
          >
            {periods.map((p) => (
              <option key={p.id} value={p.id}>
                {p.yearMonth} ({p.status})
              </option>
            ))}
          </select>

          <form onSubmit={handleCreatePeriod} className="flex items-center gap-1">
            <input
              type="text"
              value={newYearMonth}
              onChange={(e) => setNewYearMonth(e.target.value)}
              placeholder="YYYY-MM"
              className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Plus className="h-4 w-4" /> 회차 추가
            </button>
          </form>
        </div>
      </header>

      {/* Banner Notification */}
      {message && (
        <div
          className={`mb-6 flex items-center gap-2 rounded-lg border px-4 py-3 text-sm ${
            message.type === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {message.type === "ok" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0" />
          )}
          <span>{message.text}</span>
        </div>
      )}

      {/* Upload Cards */}
      <section className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-800">1. 내부 매입 명세 엑셀</h2>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
              {detail?.internalLines.length ?? 0}행
            </span>
          </div>
          <p className="mt-1 truncate text-xs text-slate-500">
            파일: {detail?.internalFileName ?? "미업로드"}
          </p>
          <label className="mt-3 flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:border-indigo-400 hover:bg-indigo-50/40">
            <Upload className="h-3.5 w-3.5" />
            <span>엑셀 업로드 (.xlsx)</span>
            <input
              type="file"
              accept=".xlsx"
              className="hidden"
              disabled={loading || !selectedId}
              onChange={(e) => {
                handleUpload("upload-internal", "내부 매입 명세", e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-800">2. ECOUNT 월 구매현황</h2>
            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">
              {detail?.ecountLines.length ?? 0}행
            </span>
          </div>
          <p className="mt-1 truncate text-xs text-slate-500">
            기준일시: {fmtDate(detail?.ecountAsOf ?? null)}
          </p>
          <label className="mt-3 flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:border-indigo-400 hover:bg-indigo-50/40">
            <FileSpreadsheet className="h-3.5 w-3.5" />
            <span>ECOUNT 엑셀 업로드 (.xlsx)</span>
            <input
              type="file"
              accept=".xlsx"
              className="hidden"
              disabled={loading || !selectedId}
              onChange={(e) => {
                handleUpload("upload-ecount", "ECOUNT 구매현황", e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-800">3. 홈택스 매입 세금계산서</h2>
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
              {detail?.hometaxInvoices.length ?? 0}건
            </span>
          </div>
          <p className="mt-1 truncate text-xs text-slate-500">
            기준일시: {fmtDate(detail?.hometaxAsOf ?? null)}
          </p>
          <label className="mt-3 flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:border-indigo-400 hover:bg-indigo-50/40">
            <Upload className="h-3.5 w-3.5" />
            <span>홈택스 엑셀 업로드 (.xlsx)</span>
            <input
              type="file"
              accept=".xlsx"
              className="hidden"
              disabled={loading || !selectedId}
              onChange={(e) => {
                handleUpload("upload-hometax", "홈택스 세금계산서", e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      </section>

      {/* Action Bar & KPIs */}
      <section className="mb-6 flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:flex-row lg:items-center lg:justify-between">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div>
            <p className="text-xs text-slate-500">대상 업체</p>
            <p className="text-lg font-bold text-slate-900">{results.length}곳</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">일치 / 오류·경고 / 안내</p>
            <p className="text-lg font-bold">
              <span className="text-emerald-600">{matchedCount}</span>
              <span className="mx-1 text-slate-300">/</span>
              <span className={blockingOrWarnCount > 0 ? "text-rose-600" : "text-slate-400"}>
                {blockingOrWarnCount}
              </span>
              <span className="mx-1 text-slate-300">/</span>
              <span className={infoCount > 0 ? "text-sky-600" : "text-slate-400"}>
                {infoCount}
              </span>
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">ECOUNT 합계 (VAT포함)</p>
            <p className="text-lg font-bold text-slate-900">{fmtWon(totalEcount)}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">홈택스 합계 (VAT포함)</p>
            <p className="text-lg font-bold text-indigo-700">{fmtWon(totalHometax)}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleReconcile}
            disabled={loading || !selectedId}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {loading ? (
              <RefreshCw className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            업체별 3자 대사 실행
          </button>

          <a
            href={selectedId ? `/api/closing/periods/${selectedId}/export-draft` : "#"}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50"
          >
            <Download className="h-4 w-4" />
            기안용 부자재 리스트 (.xlsx)
          </a>

          <button
            type="button"
            disabled={!selectedId}
            onClick={() => setShowErpDraft(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-indigo-300 bg-indigo-50 px-4 py-2.5 text-sm font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
          >
            <FileSpreadsheet className="h-4 w-4" />
            ERP 기안자료 생성
          </button>
        </div>
      </section>

      {showErpDraft && selectedId && detail && (
        <ErpDraftModal
          periodId={selectedId}
          yearMonth={detail.yearMonth}
          onClose={() => setShowErpDraft(false)}
          onNotify={setMessage}
        />
      )}

      {/* Grouped Navigation: 일상 운영 (발주·배분) vs 월말 마감·대사 (fits cleanly in 1280px with zero clipping) */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-2.5 shadow-xs">
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 rounded bg-indigo-50 px-2 py-1 text-[11px] font-bold text-indigo-700">
            발주·배분
          </span>
          {(
            [
              ["orders", `1. 발주 입력 (${orders.length})`],
              ["allocations", `2. 배분 원장·역기입 (${allocations.length})`],
              ["confirmations", `3. 마감확인서 (${confirmations.length})`],
              ["overdue", `4. 주간 미납 (${overdueOrders.length})`],
              ["exceptionReceipts", `5. 예외 입고 (${exceptionReceipts.length})`],
            ] as [TabKey, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                activeTab === key
                  ? "bg-indigo-600 text-white shadow-xs"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1 border-t border-slate-100 pt-2 xl:border-l xl:border-t-0 xl:pl-3 xl:pt-0">
          <span className="mr-1 rounded bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700">
            월말 마감·대사
          </span>
          {(
            [
              ["reconcile", `3자 대사 (${results.length})`],
              ["exceptions", `예외·알림 (${exceptions.length})`],
              ["draft", `기안 리스트 (${paidLines.length})`],
              ["exclusions", `매입 제외 (${exclusionLogs.length})`],
              ["master", `협력업체 (${vendors.length})`],
            ] as [TabKey, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                activeTab === key
                  ? "bg-emerald-600 text-white shadow-xs"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1 border-t border-slate-100 pt-2 xl:border-l xl:border-t-0 xl:pl-3 xl:pt-0">
          <span className="mr-1 rounded bg-violet-50 px-2 py-1 text-[11px] font-bold text-violet-700">
            BOM·MRP
          </span>
          <button
            type="button"
            onClick={() => setActiveTab("m7")}
            className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === "m7"
                ? "bg-violet-600 text-white shadow-xs"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            M7 BOM·MRP·사급차감
          </button>
        </div>
      </div>

      {/* Tab Content */}
      {activeTab === "m7" && <M7WorkbenchPanel onNotify={setMessage} />}
      {activeTab === "orders" && (
        <PurchaseOrderPanel
          vendors={vendors}
          items={items}
          orders={orders}
          yearMonth={detail?.yearMonth ?? "2026-11"}
          onCreated={refreshProcurement}
          onNotify={setMessage}
        />
      )}

      {activeTab === "allocations" && (
        <AllocationLedgerPanel
          yearMonth={detail?.yearMonth ?? "2026-11"}
          allocations={allocations}
          orders={orders}
          onChanged={refreshProcurement}
          onNotify={setMessage}
        />
      )}

      {activeTab === "confirmations" && (
        <ConfirmationReplyPanel
          yearMonth={detail?.yearMonth ?? "2026-11"}
          vendors={vendors}
          orders={orders}
          confirmations={confirmations}
          onChanged={refreshProcurement}
          onNotify={setMessage}
        />
      )}

      {activeTab === "overdue" && (
        <OverdueUnrepliedPanel
          overdue={overdueOrders}
          referenceDate={overdueRefDate}
          onChangeReferenceDate={setOverdueRefDate}
          onRefresh={() => loadOverdue(overdueRefDate)}
        />
      )}

      {activeTab === "exceptionReceipts" && (
        <ExceptionReceiptPanel
          orders={orders}
          exceptions={exceptionReceipts}
          onCreated={refreshProcurement}
          onNotify={setMessage}
        />
      )}

      {activeTab === "reconcile" && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3 text-left">업체명</th>
                <th className="px-4 py-3 text-left">사업자번호</th>
                <th className="px-4 py-3 text-center">과세</th>
                <th className="px-4 py-3 text-right">내부명세 합계</th>
                <th className="px-4 py-3 text-right">ECOUNT 합계</th>
                <th className="px-4 py-3 text-right">홈택스 합계</th>
                <th className="px-4 py-3 text-right">차이 (E-H)</th>
                <th className="px-4 py-3 text-center">상태</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {results.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                    엑셀을 업로드한 뒤 &ldquo;업체별 3자 대사 실행&rdquo;을 클릭해 주세요.
                  </td>
                </tr>
              ) : (
                results.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-medium text-slate-900">{r.vendorName}</td>
                    <td className="px-4 py-3 text-slate-500">{r.businessRegNo ?? "-"}</td>
                    <td className="px-4 py-3 text-center">
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${
                          r.taxType === "ZERO_RATED"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {r.taxType === "ZERO_RATED" ? "영세율" : "과세"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{fmtWon(r.internalTotal)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{fmtWon(r.ecountTotal)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{fmtWon(r.hometaxTotal)}</td>
                    <td
                      className={`px-4 py-3 text-right font-medium tabular-nums ${
                        r.diffEcountVsHometax !== 0 ? "text-rose-600" : "text-slate-400"
                      }`}
                    >
                      {fmtWon(r.diffEcountVsHometax)}
                    </td>
                    <td className="px-4 py-3 text-center">
                      {r.status === "MATCHED" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
                          <CheckCircle2 className="h-3.5 w-3.5" /> 일치
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-700">
                          <AlertTriangle className="h-3.5 w-3.5" /> 예외
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {results.length > 0 && (
              <tfoot className="bg-indigo-50/70 font-bold text-slate-900">
                <tr>
                  <td colSpan={3} className="px-4 py-3">
                    합계 ({results.length}개 업체)
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmtWon(totalInternal)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmtWon(totalEcount)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmtWon(totalHometax)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {fmtWon(totalEcount - totalHometax)}
                  </td>
                  <td className="px-4 py-3 text-center text-xs">
                    {exceptions.length === 0 ? "전체 일치" : `예외 ${exceptions.length}건`}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}

      {activeTab === "exceptions" && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3 text-left">유형</th>
                <th className="px-4 py-3 text-left">업체명</th>
                <th className="px-4 py-3 text-left">사유</th>
                <th className="px-4 py-3 text-right">차이 금액</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {exceptions.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-10 text-center text-emerald-600">
                    감지된 예외 항목이 없습니다.
                  </td>
                </tr>
              ) : (
                exceptions.map((ex) => (
                  <tr key={ex.id}>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-semibold ${
                          ex.severity === "ERROR"
                            ? "bg-rose-100 text-rose-800"
                            : ex.severity === "WARNING"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-sky-100 text-sky-800"
                        }`}
                      >
                        [{ex.severity}] {ex.code}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-medium">{ex.vendorName}</td>
                    <td className="px-4 py-3 text-slate-700">{ex.message}</td>
                    <td className="px-4 py-3 text-right font-medium tabular-nums text-rose-600">
                      {fmtWon(ex.amountDiff)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === "draft" && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-3 py-3 text-left">업체명</th>
                <th className="px-3 py-3 text-center">유·무상</th>
                <th className="px-3 py-3 text-left">표준 품명</th>
                <th className="px-3 py-3 text-right">수량</th>
                <th className="px-3 py-3 text-right">단가</th>
                <th className="px-3 py-3 text-right">공급가액</th>
                <th className="px-3 py-3 text-right">부가세</th>
                <th className="px-3 py-3 text-right">금액</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {internalLines.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                    내부 매입 명세 엑셀을 업로드하면 기안용 부자재 리스트가 표시됩니다.
                  </td>
                </tr>
              ) : (
                internalLines.map((l) => (
                  <tr
                    key={l.id}
                    className={
                      l.paymentType === "FREE"
                        ? "bg-slate-50/80 text-slate-400"
                        : "hover:bg-slate-50/70"
                    }
                  >
                    <td className="px-3 py-2 font-medium text-slate-900">
                      {l.vendor?.name ?? l.vendorNameRaw}
                    </td>
                    <td className="px-3 py-2 text-center">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          l.paymentType === "FREE"
                            ? "bg-slate-200 text-slate-600"
                            : "bg-indigo-50 text-indigo-700"
                        }`}
                      >
                        {l.paymentType === "FREE" ? "무상(제외)" : "유상"}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-slate-800">
                      {l.standardItemName ?? l.itemName}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {Number(l.quantity).toLocaleString("ko-KR")}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {Number(l.unitPrice).toLocaleString("ko-KR")}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtWon(l.supplyAmount)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtWon(l.vatAmount)}</td>
                    <td className="px-3 py-2 text-right font-medium tabular-nums">
                      {fmtWon(l.totalAmount)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === "exclusions" && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3 text-left">사유 코드</th>
                <th className="px-4 py-3 text-left">업체명</th>
                <th className="px-4 py-3 text-left">품명</th>
                <th className="px-4 py-3 text-right">수량</th>
                <th className="px-4 py-3 text-left">제외 사유 / 판정 근거</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {exclusionLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-slate-400">
                    기록된 매입 제외 이력이 없습니다.
                  </td>
                </tr>
              ) : (
                exclusionLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="px-4 py-3">
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                        {log.reasonCode}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-900">{log.vendorName}</td>
                    <td className="px-4 py-3 text-slate-800">{log.itemName}</td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {Number(log.quantity).toLocaleString("ko-KR")}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      <div className="font-medium text-slate-800">{log.reasonText}</div>
                      {log.evidenceNote && <div className="mt-0.5">{log.evidenceNote}</div>}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === "master" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2 overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3 text-left">업체명</th>
                  <th className="px-4 py-3 text-left">법인/상호</th>
                  <th className="px-4 py-3 text-left">사업자번호</th>
                  <th className="px-4 py-3 text-center">과세구분</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {vendors.map((v) => (
                  <tr key={v.id}>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{v.name}</td>
                    <td className="px-4 py-2.5 text-slate-500">{v.legalName ?? "-"}</td>
                    <td className="px-4 py-2.5 tabular-nums text-slate-600">{v.businessRegNo}</td>
                    <td className="px-4 py-2.5 text-center text-xs">
                      {v.taxType === "ZERO_RATED" ? "영세율" : "과세"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form
            onSubmit={handleAddVendor}
            className="h-fit rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <div className="mb-4 flex items-center gap-2">
              <Building2 className="h-4 w-4 text-indigo-600" />
              <h3 className="text-sm font-semibold text-slate-900">협력업체 등록 / 갱신</h3>
            </div>
            <div className="space-y-3 text-sm">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">업체명 *</label>
                <input
                  required
                  value={newVendor.name}
                  onChange={(e) => setNewVendor((v) => ({ ...v, name: e.target.value }))}
                  placeholder="예: 좋은상자"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  사업자등록번호 *
                </label>
                <input
                  required
                  value={newVendor.businessRegNo}
                  onChange={(e) =>
                    setNewVendor((v) => ({ ...v, businessRegNo: e.target.value }))
                  }
                  placeholder="000-00-00000"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">법인/상호</label>
                <input
                  value={newVendor.legalName}
                  onChange={(e) => setNewVendor((v) => ({ ...v, legalName: e.target.value }))}
                  placeholder="예: 주식회사 좋은상자"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">과세구분</label>
                <select
                  value={newVendor.taxType}
                  onChange={(e) =>
                    setNewVendor((v) => ({
                      ...v,
                      taxType: e.target.value as "TAXABLE" | "ZERO_RATED" | "EXEMPT",
                    }))
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="TAXABLE">과세 (10%)</option>
                  <option value="ZERO_RATED">영세율 (0%)</option>
                  <option value="EXEMPT">면세 (0%)</option>
                </select>
              </div>
              <button
                type="submit"
                className="w-full rounded-lg bg-slate-900 py-2 text-sm font-semibold text-white hover:bg-slate-800"
              >
                저장
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
