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

import { BillingRequestPanel } from "./closing/BillingRequestPanel";
import { ErpDraftModal } from "./closing/ErpDraftModal";
import {
  WettrustAppShell,
  type NavKey,
  type ShellAuthState,
} from "./layout/WettrustAppShell";
import { M7WorkbenchPanel } from "./m7/M7WorkbenchPanel";
import { CustomerOrderIntakePanel } from "./sales/CustomerOrderIntakePanel";
import {
  MonthlyStockReconPanel,
  QualityRecordsPanel,
  ShipmentReportPanel,
  WarehouseTransferPanel,
} from "./logistics/DirectLogisticsViews";
import { ExecutiveDashboardView } from "./views/ExecutiveDashboardView";
import {
  DocumentSearchView,
  LotTrackingView,
  ModulePlaceholderView,
  ProductionScheduleView,
  StockDiffView,
} from "./views/OperationalSubViews";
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
import { kstDate } from "@/modules/m7/shared/time";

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
  confirmedBy?: string | null;
  confirmedAt?: string | null;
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
  ecountVendorCode?: string | null;
  name: string;
  legalName: string | null;
  businessRegNo: string;
  taxType: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
  billingBasis?: "DELIVERY" | "USAGE" | "REBILL" | "PASS_THROUGH" | "GOODS";
  bankName: string | null;
  accountNo: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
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
  reconcileMode?: "TWO_WAY" | "THREE_WAY";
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
  | "billingRequests"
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
  const [overdueRefDate, setOverdueRefDate] = useState<string>("");
  useEffect(() => {
    setOverdueRefDate((prev) => prev || kstDate(new Date()));
  }, []);
  const [exceptionReceipts, setExceptionReceipts] = useState<ExceptionReceiptView[]>([]);
  const [activeNav, setActiveNav] = useState<NavKey>("executive");
  const [activeTab, setActiveTab] = useState<TabKey>("reconcile");
  const [unreceivedSub, setUnreceivedSub] = useState<"overdue" | "exceptionReceipts">("overdue");
  const [m7Summary, setM7Summary] = useState({
    bomTotal: 0,
    bomEffective: 0,
    prodOrderCount: 0,
    pendingPostings: 0,
    openIssues: 0,
  });
  const [loading, setLoading] = useState(false);
  const [confirmingPeriod, setConfirmingPeriod] = useState(false);
  const [confirmBlockError, setConfirmBlockError] = useState<string | null>(null);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [sessionAuth, setSessionAuth] = useState<ShellAuthState>({
    checked: false,
    authenticated: false,
    userId: null,
  });
  const [periodsLoadState, setPeriodsLoadState] = useState<
    "idle" | "loading" | "ready" | "unauthenticated" | "error"
  >("idle");
  const [periodsLoadError, setPeriodsLoadError] = useState<string | null>(null);
  const [showErpDraft, setShowErpDraft] = useState(false);
  const [message, setMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [newYearMonth, setNewYearMonth] = useState("2026-12");
  const [stockDiffRefreshKey, setStockDiffRefreshKey] = useState(0);
  const [editingVendorId, setEditingVendorId] = useState<string | null>(null);
  const [newVendor, setNewVendor] = useState({
    name: "",
    legalName: "",
    businessRegNo: "",
    ecountVendorCode: "",
    taxType: "TAXABLE" as "TAXABLE" | "ZERO_RATED" | "EXEMPT",
    billingBasis: "DELIVERY" as "DELIVERY" | "USAGE" | "REBILL" | "PASS_THROUGH" | "GOODS",
    contactPhone: "",
    contactEmail: "",
  });

  const loadPeriods = useCallback(async () => {
    setPeriodsLoadState("loading");
    setPeriodsLoadError(null);
    try {
      const res = await fetch("/api/closing/periods", { cache: "no-store" });
      if (res.status === 401) {
        setPeriods([]);
        setSelectedId("");
        setDetail(null);
        setPeriodsLoadState("unauthenticated");
        setPeriodsLoadError("인증 세션이 필요합니다. 로그인 후 다시 시도하세요.");
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPeriodsLoadState("error");
        setPeriodsLoadError(data?.error || `회차 목록 조회 실패 (HTTP ${res.status})`);
        return;
      }
      const list: PeriodListItem[] = Array.isArray(data.periods) ? data.periods : [];
      setPeriods(list);
      setPeriodsLoadState("ready");
      setSelectedId((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev;
        const active =
          list.find((p) => p.status === "RECONCILED" || p._count.internalLines > 0) ??
          list[0];
        return active?.id || "";
      });
    } catch (err) {
      setPeriodsLoadState("error");
      setPeriodsLoadError(
        err instanceof Error ? err.message : "회차 목록 조회 중 네트워크 오류가 발생했습니다."
      );
    }
  }, []);

  const loadVendors = useCallback(async () => {
    const res = await fetch("/api/master/vendors", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    setVendors(data.vendors ?? []);
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    if (!id) return;
    const res = await fetch(`/api/closing/periods/${id}`, { cache: "no-store" });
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
    setConfirmBlockError(null);
    setShowConfirmModal(false);
  }, [selectedId]);

  // Q11: 로그인 사용자 전환·로그아웃 시 이전 사용자 데이터를 즉시 비우고, 인증 완료 직후 새로고침 없이 전 목록을 로드한다.
  useEffect(() => {
    if (!sessionAuth.checked) return;

    setPeriods([]);
    setSelectedId("");
    setDetail(null);
    setVendors([]);
    setItems([]);
    setOrders([]);
    setAllocations([]);
    setConfirmations([]);
    setOverdueOrders([]);
    setExceptionReceipts([]);
    setM7Summary({
      bomTotal: 0,
      bomEffective: 0,
      prodOrderCount: 0,
      pendingPostings: 0,
      openIssues: 0,
    });
    setMessage(null);
    setConfirmBlockError(null);
    setShowConfirmModal(false);

    if (!sessionAuth.authenticated || !sessionAuth.userId) {
      setPeriodsLoadState("unauthenticated");
      setPeriodsLoadError(null);
      setInitialLoading(false);
      return;
    }

    let active = true;
    setInitialLoading(true);

    const overviewPromise = fetch("/api/m7/overview", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d || !active) return;
        const bomVersions = d.bomVersions ?? [];
        const postings = d.postings ?? [];
        const issues = d.issues ?? [];
        setM7Summary({
          bomTotal: bomVersions.length,
          bomEffective: bomVersions.filter((v: { status: string }) => v.status === "EFFECTIVE").length,
          prodOrderCount: (d.productionOrders ?? []).length,
          pendingPostings: postings.filter((p: { status: string }) => p.status === "PENDING_EXPORT").length,
          openIssues: issues.filter((i: { status: string }) => i.status === "OPEN").length,
        });
      })
      .catch(() => {});

    Promise.allSettled([
      loadPeriods(),
      loadVendors(),
      loadItems(),
      loadOrders(),
      loadExceptionReceipts(),
      overviewPromise,
    ]).finally(() => {
      if (active) setInitialLoading(false);
    });

    return () => {
      active = false;
    };
  }, [
    sessionAuth.checked,
    sessionAuth.authenticated,
    sessionAuth.userId,
    loadPeriods,
    loadVendors,
    loadItems,
    loadOrders,
    loadExceptionReceipts,
  ]);

  useEffect(() => {
    if (!sessionAuth.authenticated || !overdueRefDate) return;
    loadOverdue(overdueRefDate);
  }, [sessionAuth.authenticated, overdueRefDate, loadOverdue]);

  // 탭 전환 시 부자재 발주 대장 및 미입고 현황을 최신 DB 상태로 즉시 재조회
  useEffect(() => {
    if (!sessionAuth.authenticated) return;
    if (activeNav === "purch-orders") {
      loadOrders();
      loadVendors();
    } else if (activeNav === "purch-unreceived") {
      loadOrders();
      loadOverdue(overdueRefDate || kstDate(new Date()));
      loadExceptionReceipts();
    } else if (activeNav === "purch-closing" && periodsLoadState === "idle") {
      loadPeriods();
    }
  }, [
    sessionAuth.authenticated,
    activeNav,
    periodsLoadState,
    loadPeriods,
    loadOrders,
    loadVendors,
    loadOverdue,
    overdueRefDate,
    loadExceptionReceipts,
  ]);

  useEffect(() => {
    if (sessionAuth.authenticated && selectedId) {
      loadDetail(selectedId);
    }
  }, [sessionAuth.authenticated, selectedId, loadDetail]);

  useEffect(() => {
    if (sessionAuth.authenticated && detail?.yearMonth) {
      loadConfirmations(detail.yearMonth);
      loadAllocations(detail.yearMonth);
    }
  }, [sessionAuth.authenticated, detail?.yearMonth, loadConfirmations, loadAllocations]);

  async function handleCreatePeriod(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    const trimmed = newYearMonth.trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(trimmed)) {
      setMessage({
        type: "err",
        text: `회차 형식은 YYYY-MM(예: 2026-11)으로 입력해 주세요. (현재 입력값: "${trimmed}")`,
      });
      return;
    }
    const res = await fetch("/api/closing/periods", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ yearMonth: trimmed }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      let errText = "회차 생성 실패";
      if (typeof data.error === "string") {
        errText = data.error.startsWith("[")
          ? "회차 형식이 올바르지 않습니다. YYYY-MM(예: 2026-11)으로 입력해 주세요."
          : data.error;
      }
      setMessage({ type: "err", text: errText });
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
        setMessage({ type: "err", text: data.error || "대사 실행 실패" });
      } else {
        const modeLabel =
          data.summary?.mode === "TWO_WAY"
            ? "2자 대사 완료 (내부·홈택스)"
            : "3자 대사 완료";
        setMessage({
          type: "ok",
          text: `${modeLabel} — 업체 ${data.summary.vendorCount}곳 중 ${data.summary.matchedCount}곳 일치, 예외 ${data.summary.totalExceptions}건`,
        });
        await Promise.all([loadPeriods(), loadDetail(selectedId)]);
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleConfirmPeriod() {
    if (!selectedId) return;
    setShowConfirmModal(false);
    setConfirmingPeriod(true);
    setConfirmBlockError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/closing/periods/${selectedId}/confirm`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        setConfirmBlockError(data.error || "마감 확정에 실패했습니다.");
        return;
      }
      setMessage({
        type: "ok",
        text: `${detail?.yearMonth ?? ""} 매입 마감 확정 완료 (확정자: ${data.period?.confirmedBy ?? "-"})`,
      });
      await Promise.all([loadPeriods(), loadDetail(selectedId)]);
    } finally {
      setConfirmingPeriod(false);
    }
  }

  async function handleAddVendor(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    const isEdit = Boolean(editingVendorId);
    const res = await fetch("/api/master/vendors", {
      method: isEdit ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(isEdit ? { id: editingVendorId, ...newVendor } : newVendor),
    });
    const data = await res.json();
    if (!res.ok) {
      setMessage({ type: "err", text: data.error || (isEdit ? "업체 수정 실패" : "업체 등록 실패") });
      return;
    }
    setEditingVendorId(null);
    setNewVendor({
      name: "",
      legalName: "",
      businessRegNo: "",
      ecountVendorCode: "",
      taxType: "TAXABLE",
      billingBasis: "DELIVERY",
      contactPhone: "",
      contactEmail: "",
    });
    await loadVendors();
    setMessage({
      type: "ok",
      text: `협력사 "${data.vendor.name}" ${isEdit ? "수정" : "등록"} 완료`,
    });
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

  const periodControls = (
    <div className="flex flex-wrap items-center gap-2">
      {periodsLoadState === "error" || periodsLoadState === "unauthenticated" ? (
        <div className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-800">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{periodsLoadError || "회차 조회 실패"}</span>
          <button
            type="button"
            onClick={() => void loadPeriods()}
            className="ml-1 rounded bg-white px-1.5 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
          >
            재시도
          </button>
        </div>
      ) : periods.length === 0 && periodsLoadState === "ready" ? (
        <span className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-500">
          등록된 마감 회차가 없습니다
        </span>
      ) : (
        <select
          value={selectedId}
          onChange={(e) => setSelectedId(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 shadow-xs"
        >
          {periods.map((p) => (
            <option key={p.id} value={p.id}>
              {p.yearMonth} ({p.status})
            </option>
          ))}
        </select>
      )}

      <form onSubmit={handleCreatePeriod} className="flex items-center gap-1">
        <input
          type="text"
          value={newYearMonth}
          onChange={(e) => setNewYearMonth(e.target.value)}
          placeholder="YYYY-MM"
          className="w-24 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
        />
        <button
          type="submit"
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <Plus className="h-3.5 w-3.5" /> 회차 추가
        </button>
      </form>
    </div>
  );

  return (
    <WettrustAppShell
      activeNav={activeNav}
      onSelectNav={(key) => {
        setActiveNav(key);
        setMessage(null);
      }}
      onAuthChange={setSessionAuth}
      counts={{
        orders: orders.length,
        overdue: overdueOrders.length,
        closingMatched: matchedCount,
        closingTotal: results.length,
        bomCount: m7Summary.bomTotal,
        prodOrderCount: m7Summary.prodOrderCount,
        pendingPostings: m7Summary.pendingPostings,
        openIssues: m7Summary.openIssues,
      }}
      headerRight={
        activeNav === "purch-closing" || activeNav === "purch-orders" || activeNav === "executive"
          ? periodControls
          : undefined
      }
    >
      {/* Banner Notification */}
      {message && (
        <div
          className={`mb-4 flex items-center gap-2 rounded-lg border px-4 py-3 text-sm ${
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

      {initialLoading && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-2.5 text-xs font-medium text-indigo-800">
          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          <span>운영 데이터를 불러오는 중입니다... (조회 완료 전 수치가 0으로 표시될 수 있습니다)</span>
        </div>
      )}

      {/* 1. 경영현황 */}
      {activeNav === "executive" && (
        <ExecutiveDashboardView
          yearMonth={detail?.yearMonth ?? null}
          matchedVendors={matchedCount}
          totalVendors={results.length}
          totalHometax={totalHometax}
          poCount={orders.length}
          overdueCount={overdueOrders.length}
          bomTotal={m7Summary.bomTotal}
          bomEffective={m7Summary.bomEffective}
          prodOrderCount={m7Summary.prodOrderCount}
          pendingPostings={m7Summary.pendingPostings}
          openIssues={m7Summary.openIssues}
          onNavigate={setActiveNav}
        />
      )}

      {/* 2. 영업관리 */}
      {activeNav === "sales-orders" && (
        <CustomerOrderIntakePanel onGoToProductionOrders={() => setActiveNav("prod-orders")} />
      )}
      {activeNav === "sales-report" && (
        <ModulePlaceholderView
          title="영업관리 · 매출보고"
          priority="우선순위 6단계 (높음)"
          sourceSystem="ECOUNT ERP"
          description="국가별·거래처별·제품별 월간/누적 매출을 자동 집계해 보고서로 생성합니다."
          nextStep="ECOUNT 매출현황 엑셀 샘플을 제공해 주시면 자동 집계 모듈을 바로 구현합니다."
        />
      )}

      {/* 3. 생산관리 */}
      {activeNav === "prod-orders" && (
        <M7WorkbenchPanel
          onNotify={setMessage}
          defaultSubTab="bom"
          visibleSubTabs={["bom", "mrp"]}
        />
      )}
      {activeNav === "prod-schedule" && (
        <ProductionScheduleView mode="schedule" overdueOrders={overdueOrders} />
      )}
      {activeNav === "prod-delays" && (
        <ProductionScheduleView mode="delays" overdueOrders={overdueOrders} />
      )}

      {/* 4. 구매관리 > 부자재 발주 */}
      {activeNav === "purch-orders" && (
        <PurchaseOrderPanel
          vendors={vendors}
          items={items}
          orders={orders}
          yearMonth={detail?.yearMonth ?? kstDate(new Date()).slice(0, 7)}
          onCreated={refreshProcurement}
          onNotify={setMessage}
        />
      )}

      {/* 4. 구매관리 > 미입고현황 */}
      {activeNav === "purch-unreceived" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setUnreceivedSub("overdue")}
              className={`rounded-lg px-3.5 py-2 text-xs font-semibold ${
                unreceivedSub === "overdue"
                  ? "bg-indigo-600 text-white shadow-xs"
                  : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              주간 미납 목록 (+14일 · {overdueOrders.length})
            </button>
            <button
              type="button"
              onClick={() => setUnreceivedSub("exceptionReceipts")}
              className={`rounded-lg px-3.5 py-2 text-xs font-semibold ${
                unreceivedSub === "exceptionReceipts"
                  ? "bg-indigo-600 text-white shadow-xs"
                  : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              제조소 입고 확인 · 예외/반품 ({exceptionReceipts.length})
            </button>
          </div>
          {unreceivedSub === "overdue" ? (
            <OverdueUnrepliedPanel
              overdue={overdueOrders}
              referenceDate={overdueRefDate}
              onChangeReferenceDate={(d: string) => {
                setOverdueRefDate(d);
                loadOverdue(d);
              }}
              onRefresh={() => loadOverdue(overdueRefDate)}
            />
          ) : (
            <ExceptionReceiptPanel
              orders={orders}
              exceptions={exceptionReceipts}
              onCreated={refreshProcurement}
              onNotify={setMessage}
            />
          )}
        </div>
      )}

      {/* 4. 구매관리 > 사급재고 대조 */}
      {activeNav === "purch-consigned" && (
        <M7WorkbenchPanel
          onNotify={setMessage}
          defaultSubTab="deductions"
          visibleSubTabs={["deductions"]}
        />
      )}

      {/* 5. 물류관리 (직납·직출하 · 세종 창고이동 · 월말 대조) */}
      {activeNav === "logi-transfer" && <WarehouseTransferPanel />}
      {activeNav === "logi-shipments" && <ShipmentReportPanel />}
      {activeNav === "logi-stock-diff" && (
        <div className="space-y-6">
          <MonthlyStockReconPanel
            onUploaded={() => setStockDiffRefreshKey((n) => n + 1)}
          />
          <StockDiffView refreshKey={stockDiffRefreshKey} />
        </div>
      )}

      {/* 6. 수출관리 */}
      {activeNav === "export-invoice" && (
        <ModulePlaceholderView
          title="수출관리 · 인보이스 (Commercial Invoice)"
          priority="우선순위 7단계 (높음)"
          sourceSystem="ECOUNT ERP · BOM 포장 기준"
          description="수출 주문 및 제품 단가·HS코드·포장 기준을 바탕으로 Commercial Invoice 엑셀/PDF를 자동 생성합니다."
          nextStep="기존 수출 인보이스 양식을 공유해 주시면 자동 작성 템플릿으로 통합합니다."
        />
      )}
      {activeNav === "export-packing" && (
        <ModulePlaceholderView
          title="수출관리 · 패킹리스트 (Packing List)"
          priority="우선순위 7단계 (높음)"
          sourceSystem="M7 BOM (카톤 입수 · 팔레트 기준)"
          description="등록된 BOM 마스터의 카톤당 포장·제품 수량 및 팔레트 기준을 활용해 Packing List를 자동 산출합니다."
          nextStep="수출 패킹리스트 양식을 공유해 주시면 BOM 마스터와 즉시 연동합니다."
        />
      )}

      {/* 7. 품질관리 */}
      {activeNav === "qa-pending" && <QualityRecordsPanel />}
      {activeNav === "qa-lot" && <LotTrackingView />}

      {/* 8. 문서검색 */}
      {activeNav === "docs-search" && <DocumentSearchView />}

      {/* 4. 구매관리 > 매입마감 (자동 2자/3자 대사 · 배분 · 발행요청 · 마감확인서 · 기안 전체) */}
      {activeNav === "purch-closing" && (() => {
        const isTwoWay = (detail?.reconcileMode ?? "TWO_WAY") === "TWO_WAY";
        const hasAccidentalEcount = isTwoWay && (detail?.ecountLines.length ?? 0) > 0;
        const isPeriodClosed = detail?.status === "CLOSED" || detail?.status === "APPROVED";
        return (
        <>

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
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-800">2. ECOUNT 월 구매현황</h2>
            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">
              {isTwoWay
                ? hasAccidentalEcount
                  ? `참고 ${detail?.ecountLines.length ?? 0}행 (대사 제외)`
                  : "부자재 2자 고정 · 미사용"
                : `${detail?.ecountLines.length ?? 0}행`}
            </span>
          </div>
          <p className="mt-1 truncate text-xs text-slate-500">
            {isTwoWay
              ? "부자재 회차는 내부명세·홈택스 2자 대사로 고정됩니다."
              : `기준일시: ${fmtDate(detail?.ecountAsOf ?? null)}`}
          </p>
          {hasAccidentalEcount && !isPeriodClosed && (
            <button
              type="button"
              disabled={loading || !selectedId}
              onClick={async () => {
                if (!selectedId) return;
                setLoading(true);
                setMessage(null);
                try {
                  const res = await fetch(`/api/closing/periods/${selectedId}/upload-ecount`, {
                    method: "DELETE",
                  });
                  const data = await res.json().catch(() => ({}));
                  if (!res.ok) {
                    setMessage({ type: "err", text: data.error || "ECOUNT 구매자료 제거 실패" });
                  } else {
                    setMessage({
                      type: "ok",
                      text: `오입력된 ECOUNT 구매현황 ${data.deletedCount ?? 0}행을 제거했습니다.`,
                    });
                    await Promise.all([loadPeriods(), loadDetail(selectedId)]);
                  }
                } finally {
                  setLoading(false);
                }
              }}
              className="mt-2 w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
            >
              오입력 ECOUNT 구매자료 제거 ({detail?.ecountLines.length ?? 0}행)
            </button>
          )}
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

      {/* Reconciliation Mode Banner */}
      <div
        className={`mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs ${
          isTwoWay
            ? "border-amber-200 bg-amber-50/70 text-amber-900"
            : "border-indigo-200 bg-indigo-50/70 text-indigo-900"
        }`}
      >
        <div className="flex items-center gap-2 font-semibold">
          <span
            className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-bold ${
              isTwoWay
                ? "bg-amber-200/80 text-amber-900"
                : "bg-indigo-200/80 text-indigo-900"
            }`}
          >
            {isTwoWay ? "2자 대사 모드" : "3자 대사 모드"}
          </span>
          <span>
            {isTwoWay
              ? "ECOUNT 구매 미연동 — 내부 매입 명세 vs 홈택스 세금계산서 기준으로 대사합니다."
              : "내부 매입 명세 · ECOUNT 구매현황 · 홈택스 세금계산서 3자 대사 기준입니다."}
          </span>
        </div>
        {isTwoWay && (
          <span className="text-[11px] text-amber-700">
            부자재 마감 회차는 2자 대사로 고정되어 참고용 구매행이 있어도 3자로 자동 전환되지 않습니다.
          </span>
        )}
      </div>

      {/* Action Bar & KPIs */}
      <section className="mb-6 flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs 2xl:flex-row 2xl:items-center 2xl:justify-between">
        <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
          <div className="whitespace-nowrap">
            <p className="text-xs text-slate-500">대상 업체</p>
            <p className="text-lg font-bold text-slate-900">{results.length}곳</p>
          </div>
          <div className="whitespace-nowrap">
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
          <div className="whitespace-nowrap">
            <p className="text-xs text-slate-500">
              {isTwoWay ? "내부명세 합계 (VAT포함)" : "ECOUNT 합계 (VAT포함)"}
            </p>
            <p className="text-lg font-bold text-slate-900">
              {fmtWon(isTwoWay ? totalInternal : totalEcount)}
            </p>
          </div>
          <div className="whitespace-nowrap">
            <p className="text-xs text-slate-500">홈택스 합계 (VAT포함)</p>
            <p className="text-lg font-bold text-indigo-700">{fmtWon(totalHometax)}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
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
            {isTwoWay ? "업체별 2자 대사 실행 (내부·홈택스)" : "업체별 3자 대사 실행"}
          </button>

          {detail?.status === "DRAFT" || !selectedId ? (
            <button
              type="button"
              onClick={() =>
                setConfirmBlockError("먼저 업체별 대사 실행을 완료한 뒤 기안용 엑셀을 출력할 수 있습니다.")
              }
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-100 px-4 py-2.5 text-sm font-semibold text-slate-400"
            >
              <Download className="h-4 w-4" />
              기안용 부자재 리스트 (.xlsx)
            </button>
          ) : (
            <a
              href={`/api/closing/periods/${selectedId}/export-draft`}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50"
            >
              <Download className="h-4 w-4" />
              기안용 부자재 리스트 (.xlsx)
            </a>
          )}

          <button
            type="button"
            disabled={!selectedId}
            onClick={() => setShowErpDraft(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-indigo-300 bg-indigo-50 px-4 py-2.5 text-sm font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
          >
            <FileSpreadsheet className="h-4 w-4" />
            ERP 기안자료 생성
          </button>

          {detail?.status === "CLOSED" ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              마감 확정됨 ({detail.confirmedBy ?? "-"} · {fmtDate(detail.confirmedAt ?? null)})
            </span>
          ) : (
            <button
              type="button"
              disabled={loading || confirmingPeriod || !selectedId || detail?.status !== "RECONCILED"}
              onClick={() => {
                setConfirmBlockError(null);
                setShowConfirmModal(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" />
              {confirmingPeriod ? "확정 중..." : "마감 확정"}
            </button>
          )}
        </div>
        {confirmBlockError && (
          <div className="mt-3 w-full rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800">
            {confirmBlockError}
          </div>
        )}
      </section>

      {showConfirmModal && detail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <h3 className="text-base font-bold text-slate-900">매입 마감 확정 확인</h3>
            <p className="mt-1 text-xs text-slate-600">
              아래 집계와 주의 사항을 확인한 뒤 마감 확정을 진행하세요.
            </p>
            <dl className="mt-3 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <div className="flex justify-between">
                <dt className="text-slate-500">귀속월</dt>
                <dd className="font-mono font-bold text-slate-900">{detail.yearMonth}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">{isTwoWay ? "내부명세 합계" : "ECOUNT 합계"}</dt>
                <dd className="font-mono font-semibold text-slate-900">
                  {fmtWon(isTwoWay ? totalInternal : totalEcount)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">홈택스 합계</dt>
                <dd className="font-mono font-semibold text-indigo-700">{fmtWon(totalHometax)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">미확인 단가 건수</dt>
                <dd className="font-mono font-semibold text-amber-800">
                  {exceptions.filter((e) => e.message.includes("단가 미확인")).length}건
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">미확정 배분 건수</dt>
                <dd className="font-mono font-semibold text-amber-800">
                  {allocations.filter((a) => a.status === "PROPOSED").length}건
                </dd>
              </div>
            </dl>
            <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-900">
              확정 후 해제 기능 추가 예정입니다. 확정(CLOSED) 시 해당 귀속월의 재업로드·재대사·배분 변경이 잠깁니다.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                취소
              </button>
              <button
                type="button"
                disabled={confirmingPeriod}
                onClick={() => void handleConfirmPeriod()}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                확정 진행
              </button>
            </div>
          </div>
        </div>
      )}

      {showErpDraft && selectedId && detail && (
        <ErpDraftModal
          periodId={selectedId}
          yearMonth={detail.yearMonth}
          onClose={() => setShowErpDraft(false)}
          onNotify={setMessage}
        />
      )}

      {/* 매입마감 내부 서브탭 */}
      <div className="mb-4 flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white p-2 shadow-xs">
        {(
          [
            ["reconcile", `${isTwoWay ? "2자 대사" : "3자 대사"} (${results.length})`],
            ["allocations", `배분 원장·역기입 (${allocations.length})`],
            ["billingRequests", "발행 요청"],
            ["confirmations", `마감확인서 (${confirmations.length})`],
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
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === key
                ? "bg-indigo-600 text-white shadow-xs"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 매입마감 Tab Content */}
      {activeTab === "allocations" && (
        <AllocationLedgerPanel
          yearMonth={detail?.yearMonth ?? null}
          allocations={allocations}
          orders={orders}
          onChanged={refreshProcurement}
          onNotify={setMessage}
        />
      )}

      {activeTab === "billingRequests" && (
        <BillingRequestPanel
          yearMonth={detail?.yearMonth ?? null}
          periodLocked={isPeriodClosed}
          onChanged={() => {
            void refreshProcurement();
            if (selectedId) void loadDetail(selectedId);
          }}
        />
      )}

      {activeTab === "confirmations" && (
        <ConfirmationReplyPanel
          yearMonth={detail?.yearMonth ?? null}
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
                <th className="px-4 py-3 text-right">
                  {isTwoWay ? "ECOUNT (미연동)" : "ECOUNT 합계"}
                </th>
                <th className="px-4 py-3 text-right">홈택스 합계</th>
                <th className="px-4 py-3 text-right">
                  {isTwoWay ? "차이 (내부-홈택스)" : "차이 (E-H)"}
                </th>
                <th className="px-4 py-3 text-center">상태</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {results.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                    엑셀을 업로드한 뒤 &ldquo;{isTwoWay ? "업체별 2자 대사 실행" : "업체별 3자 대사 실행"}&rdquo;을 클릭해 주세요.
                  </td>
                </tr>
              ) : (
                results.map((r) => {
                  const activeDiff = isTwoWay
                    ? r.diffInternalVsHometax
                    : r.diffEcountVsHometax;
                  return (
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
                    <td className="px-4 py-3 text-right tabular-nums">
                      {isTwoWay ? (
                        <span className="text-xs text-slate-400">미연동</span>
                      ) : (
                        fmtWon(r.ecountTotal)
                      )}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{fmtWon(r.hometaxTotal)}</td>
                    <td
                      className={`px-4 py-3 text-right font-medium tabular-nums ${
                        activeDiff !== 0 ? "text-rose-600" : "text-slate-400"
                      }`}
                    >
                      {fmtWon(activeDiff)}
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
                  );
                })
              )}
            </tbody>
            {results.length > 0 && (
              <tfoot className="bg-indigo-50/70 font-bold text-slate-900">
                <tr>
                  <td colSpan={3} className="px-4 py-3">
                    합계 ({results.length}개 업체)
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmtWon(totalInternal)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {isTwoWay ? (
                      <span className="text-xs font-normal text-slate-400">미연동</span>
                    ) : (
                      fmtWon(totalEcount)
                    )}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmtWon(totalHometax)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {fmtWon(isTwoWay ? totalInternal - totalHometax : totalEcount - totalHometax)}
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
                  <th className="px-4 py-3 text-left">ECOUNT 코드</th>
                  <th className="px-4 py-3 text-left">연락처 (전화 / 이메일)</th>
                  <th className="px-4 py-3 text-center">과세구분</th>
                  <th className="px-4 py-3 text-center">관리</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {vendors.map((v) => (
                  <tr key={v.id}>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{v.name}</td>
                    <td className="px-4 py-2.5 text-slate-500">{v.legalName ?? "-"}</td>
                    <td className="px-4 py-2.5 tabular-nums text-slate-600">{v.businessRegNo}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600">
                      {v.ecountVendorCode || <span className="text-rose-600">미입력</span>}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">
                      {v.contactPhone || v.contactEmail ? (
                        <div>
                          {v.contactPhone && <div>{v.contactPhone}</div>}
                          {v.contactEmail && (
                            <div className="text-[11px] text-slate-500">{v.contactEmail}</div>
                          )}
                        </div>
                      ) : (
                        <span className="text-amber-600">미등록</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-center text-xs">
                      {v.taxType === "ZERO_RATED" ? "영세율" : "과세"}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingVendorId(v.id);
                          setNewVendor({
                            name: v.name,
                            legalName: v.legalName ?? "",
                            businessRegNo: v.businessRegNo,
                            ecountVendorCode: v.ecountVendorCode ?? "",
                            taxType: v.taxType,
                            billingBasis: v.billingBasis ?? "DELIVERY",
                            contactPhone: v.contactPhone ?? "",
                            contactEmail: v.contactEmail ?? "",
                          });
                        }}
                        className="rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        수정
                      </button>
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
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  ECOUNT 거래처코드
                </label>
                <input
                  value={newVendor.ecountVendorCode}
                  onChange={(e) =>
                    setNewVendor((v) => ({ ...v, ecountVendorCode: e.target.value }))
                  }
                  placeholder="ECOUNT 등록 코드 (예: 4248801732 · 미입력 시 발주서 차단)"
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
                <label className="mb-1 block text-xs font-medium text-slate-600">전화번호</label>
                <input
                  value={newVendor.contactPhone}
                  onChange={(e) =>
                    setNewVendor((v) => ({ ...v, contactPhone: e.target.value }))
                  }
                  placeholder="예: 010-2094-7622"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">이메일</label>
                <input
                  type="email"
                  value={newVendor.contactEmail}
                  onChange={(e) =>
                    setNewVendor((v) => ({ ...v, contactEmail: e.target.value }))
                  }
                  placeholder="예: contact@vendor.co.kr"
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
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">청구기준</label>
                <select
                  value={newVendor.billingBasis}
                  onChange={(e) =>
                    setNewVendor((v) => ({
                      ...v,
                      billingBasis: e.target.value as
                        | "DELIVERY"
                        | "USAGE"
                        | "REBILL"
                        | "PASS_THROUGH"
                        | "GOODS",
                    }))
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="DELIVERY">납품 기준 (DELIVERY)</option>
                  <option value="USAGE">사용량 기준 (USAGE)</option>
                  <option value="REBILL">재청구 (REBILL)</option>
                  <option value="PASS_THROUGH">경유 청구 (PASS_THROUGH)</option>
                  <option value="GOODS">상품 (GOODS)</option>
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
        </>
        );
      })()}
    </WettrustAppShell>
  );
}
