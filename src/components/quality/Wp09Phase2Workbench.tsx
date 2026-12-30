"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  FileCheck2,
  PackageCheck,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { kstDate } from "@/modules/m7/shared/time";

interface IncidentEventItem {
  id: string;
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  title: string;
  content: string;
  assignee: string | null;
  dueDate: string | null;
  evidenceRef: string | null;
  recordedBy: string;
  recordedAt: string;
}

interface QualityIncidentItem {
  id: string;
  incidentCode: string;
  incidentType: string;
  lotId: string | null;
  normalizedLotNo: string | null;
  manufacturerCode: string;
  itemCode: string;
  description: string | null;
  status: string; // WP-08A gate status
  investigationStatus: string; // WP-09 Phase 2 status
  impactScopeSummary: string | null;
  investigationSummary: string | null;
  actionSummary: string | null;
  unresolvedDisposition: string | null;
  closedBy: string | null;
  closedAt: string | null;
  closureReason: string | null;
  events: IncidentEventItem[];
  actualRecallCases: Array<{
    id: string;
    recallNo: string;
    status: string;
    fullyRecovered: boolean;
  }>;
}

interface ActualRecallCustomerItem {
  id: string;
  customerCode: string | null;
  customerName: string;
  unit: string;
  shippedQty: number;
  confirmedTargetQty: number | null;
  targetQtyConfirmed: boolean;
  effectiveRecoveredQty: number;
  unrecoveredQty: number | null;
  overRecoveredQty: number;
  exceptionReceiptCount: number;
  manualReturnRef: string | null;
  manualReturnQtyNote: string | null;
  contactable: boolean;
  contactStatus: string;
  contactSummary: string | null;
  progressStatus: string;
  unrecoveredReason: string | null;
  active: boolean;
}

interface ActualRecallCaseItem {
  id: string;
  recallNo: string;
  incidentId: string;
  incidentCode: string | null;
  sourceMockRecallNo: string | null;
  lotId: string;
  itemCode: string;
  normalizedLotNo: string;
  initiatedOn: string;
  scopeAsOfDate: string;
  status: string;
  fullyRecovered: boolean;
  initiationReason: string;
  closureReason: string | null;
  unrecoveredDisposition: string | null;
  summary: {
    unitSummaries: Array<{
      unit: string;
      totalShippedQty: number;
      confirmedTargetQty: number;
      effectiveRecoveredQty: number;
      unrecoveredQty: number;
      unconfirmedTargetCustomerCount: number;
    }>;
    unregisteredContactCount: number;
    exceptionReceiptCount: number;
    fullyRecovered: boolean;
  };
  customers: ActualRecallCustomerItem[];
  receipts: Array<{
    id: string;
    receivedOn: string;
    customerName: string;
    qty: number;
    unit: string;
    warehouseName: string;
    isException: boolean;
    exceptionReason: string | null;
    correctionOfId: string | null;
  }>;
  scopeChanges: Array<{
    id: string;
    changeType: string;
    reason: string;
    changedBy: string;
    changedAt: string;
  }>;
}

interface MfdsReviewItem {
  id: string;
  incidentId: string;
  incidentCode: string;
  determination: string;
  productCategory: string | null;
  formReference: string | null;
  dueDate: string | null;
  dueDateBasis: string | null;
  rationale: string;
  reviewedBy: string;
  reviewedAt: string;
}

interface MfdsSnapshotItem {
  id: string;
  incidentId: string;
  incidentCode: string;
  recallNo: string | null;
  versionNo: number;
  reportKind: string;
  status: string;
  submitted: boolean;
  asOfAt: string;
  snapshotHash: string;
  note: string | null;
  createdBy: string;
  createdAt: string;
  submissions: Array<{
    id: string;
    submittedOn: string;
    submittedBy: string;
    receiptNo: string;
    evidenceRef: string;
  }>;
}

const INV_STATUS_LABEL: Record<string, string> = {
  RECEIVED: "접수",
  INVESTIGATING: "조사 중",
  ACTION_IN_PROGRESS: "조치 중",
  CLOSED: "종결",
  REOPENED: "재개",
};

const PROGRESS_LABEL: Record<string, string> = {
  WAITING_CONTACT: "연락 대기",
  CONTACTING: "연락·확인 중",
  RECOVERING: "회수 진행",
  COMPLETED: "처리 완료",
};

const MFDS_DET_LABEL: Record<string, string> = {
  NEEDS_REVIEW: "검토 필요",
  REPORTABLE: "신고 대상",
  NOT_REPORTABLE: "비대상",
};

export function Wp09Phase2Workbench() {
  const [tab, setTab] = useState<"INCIDENTS" | "ACTUAL_RECALL" | "MFDS">("INCIDENTS");
  const [incidents, setIncidents] = useState<QualityIncidentItem[]>([]);
  const [recallCases, setRecallCases] = useState<ActualRecallCaseItem[]>([]);
  const [mfdsReviews, setMfdsReviews] = useState<MfdsReviewItem[]>([]);
  const [mfdsSnapshots, setMfdsSnapshots] = useState<MfdsSnapshotItem[]>([]);
  const [selectedIncidentId, setSelectedIncidentId] = useState("");
  const [selectedCaseId, setSelectedCaseId] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Incident event form
  const [evType, setEvType] = useState("INVESTIGATION_NOTE");
  const [evNextStatus, setEvNextStatus] = useState("");
  const [evTitle, setEvTitle] = useState("");
  const [evContent, setEvContent] = useState("");
  const [evEvidence, setEvEvidence] = useState("");
  const [impactScope, setImpactScope] = useState("");
  const [invSummary, setInvSummary] = useState("");
  const [actSummary, setActSummary] = useState("");
  const [unresDisp, setUnresDisp] = useState("");

  // Actual recall initiation form
  const [initAsOfDate, setInitAsOfDate] = useState("");
  const [initReason, setInitReason] = useState("");

  // Split receipt form (P1-3: persist idempotencyKey until save succeeds)
  const [rcptIdempotencyKey, setRcptIdempotencyKey] = useState("");
  const [rcptCustomerId, setRcptCustomerId] = useState("");
  const [rcptDate, setRcptDate] = useState("");
  const [rcptQty, setRcptQty] = useState("");
  const [rcptWarehouse, setRcptWarehouse] = useState("세종 창고 (W-SJ)");
  const [rcptEvidence, setRcptEvidence] = useState("");
  const [rcptOverReason, setRcptOverReason] = useState("");
  const [rcptOverPrompt, setRcptOverPrompt] = useState<string | null>(null);

  // Customer target confirmation form (이슈 3)
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null);
  const [custTargetQty, setCustTargetQty] = useState("");
  const [custProgressStatus, setCustProgressStatus] = useState("RECOVERING");
  const [custUnrecoveredReason, setCustUnrecoveredReason] = useState("");
  const [custNote, setCustNote] = useState("");
  const [custActionError, setCustActionError] = useState<string | null>(null);

  // Scope change form (이슈 3)
  const [scopeChangeType, setScopeChangeType] = useState<"ADD_SHIPMENT" | "EXCLUDE_TARGET">("ADD_SHIPMENT");
  const [scopeAsOfDate, setScopeAsOfDate] = useState("");
  const [scopeExcludeCustomerId, setScopeExcludeCustomerId] = useState("");
  const [scopeReason, setScopeReason] = useState("");
  const [scopeActionError, setScopeActionError] = useState<string | null>(null);

  // Recall close form (이슈 3)
  const [closeReason, setCloseReason] = useState("");
  const [closeDisposition, setCloseDisposition] = useState("");
  const [closeActionError, setCloseActionError] = useState<string | null>(null);

  // MFDS review & submission forms
  const [mfdsDet, setMfdsDet] = useState("NEEDS_REVIEW");
  const [mfdsRationale, setMfdsRationale] = useState("");
  const [mfdsDueDate, setMfdsDueDate] = useState("");
  const [mfdsDueBasis, setMfdsDueBasis] = useState("");
  const [mfdsKind, setMfdsKind] = useState("INTERNAL_REVIEW");
  const [subSnapshotId, setSubSnapshotId] = useState("");
  const [subDate, setSubDate] = useState("");

  useEffect(() => {
    const today = kstDate(new Date());
    setInitAsOfDate((v) => v || today);
    setRcptDate((v) => v || today);
    setSubDate((v) => v || today);
    setRcptIdempotencyKey(
      (v) =>
        v ||
        (typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `rcpt-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    );
  }, []);
  const [subReceiptNo, setSubReceiptNo] = useState("");
  const [subEvidence, setSubEvidence] = useState("");

  const loadAll = useCallback(async () => {
    try {
      const [incRes, actRes, mfdsRes] = await Promise.all([
        fetch("/api/m7/unreleased-incidents"),
        fetch("/api/m7/actual-recalls"),
        fetch("/api/m7/mfds-reports"),
      ]);
      if (incRes.ok) {
        const d = (await incRes.json()) as { incidents?: QualityIncidentItem[] };
        const list = d.incidents ?? [];
        setIncidents(list);
        if (!selectedIncidentId && list[0]) setSelectedIncidentId(list[0].id);
      }
      if (actRes.ok) {
        const d = (await actRes.json()) as { cases?: ActualRecallCaseItem[] };
        const list = d.cases ?? [];
        setRecallCases(list);
        if (!selectedCaseId && list[0]) setSelectedCaseId(list[0].id);
      }
      if (mfdsRes.ok) {
        const d = (await mfdsRes.json()) as {
          reviews?: MfdsReviewItem[];
          snapshots?: MfdsSnapshotItem[];
        };
        setMfdsReviews(d.reviews ?? []);
        setMfdsSnapshots(d.snapshots ?? []);
      }
    } catch {
      // ignore initial load errors
    }
  }, [selectedCaseId, selectedIncidentId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const selectedIncident = incidents.find((i) => i.id === selectedIncidentId) ?? incidents[0] ?? null;
  const selectedCase = recallCases.find((c) => c.id === selectedCaseId) ?? recallCases[0] ?? null;

  const submitIncidentEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedIncident) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/m7/unreleased-incidents/${selectedIncident.id}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: evType,
          nextStatus: evNextStatus || undefined,
          title: evTitle || undefined,
          content: evContent,
          evidenceRef: evEvidence || undefined,
          impactScopeSummary: impactScope || undefined,
          investigationSummary: invSummary || undefined,
          actionSummary: actSummary || undefined,
          unresolvedDisposition: unresDisp || undefined,
        }),
      });
      const json = (await res.json()) as { message?: string };
      if (!res.ok) {
        setNotice({ ok: false, text: json.message ?? "사건 이력 기록 실패" });
        return;
      }
      setEvTitle("");
      setEvContent("");
      setEvEvidence("");
      setNotice({ ok: true, text: "품질사건 이력이 불변 기록되었습니다 (WP-08A 출하 게이트 상태 보존)." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const initiateActualRecall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedIncident) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/m7/actual-recalls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          incidentId: selectedIncident.id,
          scopeAsOfDate: initAsOfDate,
          initiationReason: initReason,
        }),
      });
      const json = (await res.json()) as { message?: string; recallCase?: ActualRecallCaseItem };
      if (!res.ok) {
        setNotice({ ok: false, text: json.message ?? "실제 회수 개시 실패" });
        return;
      }
      setInitReason("");
      if (json.recallCase) setSelectedCaseId(json.recallCase.id);
      setNotice({ ok: true, text: `실제 회수(${json.recallCase?.recallNo})가 개시되었습니다.` });
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const submitSplitReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCase) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/m7/actual-recalls/${selectedCase.id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: rcptIdempotencyKey,
          customerTargetId: rcptCustomerId || undefined,
          receivedOn: rcptDate,
          qty: Number(rcptQty),
          warehouseName: rcptWarehouse,
          evidenceRef: rcptEvidence || undefined,
          ...(rcptOverReason.trim() ? { overReceiptReason: rcptOverReason.trim() } : {}),
        }),
      });
      const json = (await res.json()) as {
        code?: string;
        message?: string;
        duplicate?: boolean;
        receipt?: { isException?: boolean; exceptionReason?: string };
      };
      if (!res.ok) {
        if (res.status === 409 && json.code === "OVER_RECEIPT_QTY") {
          setRcptOverPrompt(json.message ?? "기준 수량을 초과했습니다. 초과 사유를 입력해 예외 입고로 기록하세요.");
          return;
        }
        setNotice({ ok: false, text: json.message ?? "회수 입고 기록 실패" });
        return;
      }
      // Rotate idempotencyKey ONLY after confirmed save success (P1-3)
      setRcptIdempotencyKey(
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `rcpt-${Date.now()}-${Math.random().toString(36).slice(2)}`
      );
      setRcptQty("");
      setRcptEvidence("");
      setRcptOverReason("");
      setRcptOverPrompt(null);
      setNotice({
        ok: true,
        text: json.duplicate
          ? "동일 입고 요청이 이미 반영되어 중복 저장하지 않았습니다."
          : json.receipt?.isException
            ? `입고 기록 완료 (예외 수량 분리: ${json.receipt.exceptionReason})`
            : "분할 회수 입고가 정상 기록되었습니다.",
      });
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const submitCustomerTargetConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCase || !editingCustomerId) return;
    setBusy(true);
    setCustActionError(null);
    try {
      const parsedQty = custTargetQty.trim() === "" ? null : Number(custTargetQty);
      const res = await fetch(
        `/api/m7/actual-recalls/${selectedCase.id}/customers/${editingCustomerId}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            eventType: parsedQty !== null ? "HOLDING_CONFIRMED" : "CONTACT_ATTEMPT",
            confirmedTargetQty: parsedQty,
            progressStatus: custProgressStatus,
            unrecoveredReason: custUnrecoveredReason.trim() || null,
            note: custNote.trim(),
          }),
        }
      );
      const json = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setCustActionError(json.message ?? "고객 대상량 확정 실패");
        return;
      }
      setEditingCustomerId(null);
      setCustTargetQty("");
      setCustUnrecoveredReason("");
      setCustNote("");
      setNotice({ ok: true, text: "거래처 대상량 및 회수 진행 기록이 저장되었습니다." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const submitScopeChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCase) return;
    setBusy(true);
    setScopeActionError(null);
    try {
      const res = await fetch(`/api/m7/actual-recalls/${selectedCase.id}/scope-changes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          changeType: scopeChangeType,
          ...(scopeChangeType === "ADD_SHIPMENT"
            ? { newScopeAsOfDate: scopeAsOfDate || kstDate(new Date()) }
            : { excludeCustomerTargetId: scopeExcludeCustomerId }),
          reason: scopeReason.trim(),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setScopeActionError(json.message ?? "회수 범위 변경 실패");
        return;
      }
      setScopeReason("");
      setScopeExcludeCustomerId("");
      setNotice({ ok: true, text: "실제 회수 범위 변경이 반영되었습니다." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const submitCloseRecallCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCase) return;
    setBusy(true);
    setCloseActionError(null);
    try {
      const res = await fetch(`/api/m7/actual-recalls/${selectedCase.id}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          closureReason: closeReason.trim(),
          unrecoveredDisposition: closeDisposition.trim() || null,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setCloseActionError(json.message ?? "실제 회수 종결 실패");
        return;
      }
      setCloseReason("");
      setCloseDisposition("");
      setNotice({ ok: true, text: `실제 회수(${selectedCase.recallNo})가 종결되었습니다.` });
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const submitMfdsReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedIncident) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/m7/mfds-reports/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          incidentId: selectedIncident.id,
          recallCaseId: selectedCase?.id ?? null,
          determination: mfdsDet,
          dueDate: mfdsDueDate || null,
          dueDateBasis: mfdsDueBasis || null,
          rationale: mfdsRationale,
        }),
      });
      const json = (await res.json()) as { message?: string };
      if (!res.ok) {
        setNotice({ ok: false, text: json.message ?? "식약처 신고 검토 기록 실패" });
        return;
      }
      setMfdsRationale("");
      setNotice({ ok: true, text: "식약처 신고 검토 근거가 기록되었습니다." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const createMfdsSnapshot = async () => {
    if (!selectedIncident) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/m7/mfds-reports/snapshots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          incidentId: selectedIncident.id,
          recallCaseId: selectedCase?.id ?? null,
          reportKind: mfdsKind,
        }),
      });
      const json = (await res.json()) as { message?: string; snapshot?: MfdsSnapshotItem };
      if (!res.ok) {
        setNotice({ ok: false, text: json.message ?? "보고 자료 확정 실패" });
        return;
      }
      setNotice({
        ok: true,
        text: `보고 자료 v${json.snapshot?.versionNo} 확정본이 보존되었습니다 (외부 제출 증빙 연결 전까지 미제출 상태).`,
      });
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const submitMfdsSubmission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subSnapshotId) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/m7/mfds-reports/snapshots/${subSnapshotId}/submissions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          submittedOn: subDate,
          receiptNo: subReceiptNo,
          evidenceRef: subEvidence,
        }),
      });
      const json = (await res.json()) as { message?: string };
      if (!res.ok) {
        setNotice({ ok: false, text: json.message ?? "제출 증빙 연결 실패" });
        return;
      }
      setSubReceiptNo("");
      setSubEvidence("");
      setNotice({ ok: true, text: "외부 제출 증빙이 확정 버전에 연결되었습니다." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-indigo-600" />
          <h3 className="text-sm font-bold text-slate-900">
            WP-09 2차 — 품질사건 처리·실제 회수 추적·식약처 보고 근거
          </h3>
        </div>
        <div className="flex items-center gap-1.5">
          {(
            [
              ["INCIDENTS", "1. 품질사건 처리·종결", ClipboardCheck],
              ["ACTUAL_RECALL", "2. 실제 회수 추적", PackageCheck],
              ["MFDS", "3. 식약처 보고 근거", FileCheck2],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setNotice(null);
              }}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-semibold ${
                tab === id
                  ? "bg-indigo-600 text-white"
                  : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void loadAll()}
            className="rounded border border-slate-300 p-1 text-slate-600 hover:bg-slate-50"
            title="새로고침"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${
            notice.ok
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-900"
          }`}
        >
          {notice.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
          {notice.text}
        </div>
      )}

      {tab === "INCIDENTS" && (
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <div className="text-xs font-bold text-slate-700">품질사건 목록 ({incidents.length}건)</div>
            <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
              {incidents.map((inc) => (
                <button
                  key={inc.id}
                  type="button"
                  onClick={() => setSelectedIncidentId(inc.id)}
                  className={`w-full rounded-lg border p-2.5 text-left text-xs ${
                    selectedIncident?.id === inc.id
                      ? "border-indigo-500 bg-indigo-50/40"
                      : "border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-slate-900">{inc.incidentCode}</span>
                    <div className="flex items-center gap-1">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                        게이트:{inc.status}
                      </span>
                      <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800">
                        조사:{INV_STATUS_LABEL[inc.investigationStatus] ?? inc.investigationStatus}
                      </span>
                    </div>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-600">
                    {inc.itemCode} · LOT {inc.normalizedLotNo ?? "-"} · {inc.description ?? "-"}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {selectedIncident && (
            <form onSubmit={submitIncidentEvent} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
              <div className="text-xs font-bold text-slate-900">
                사건 이력 기록 — {selectedIncident.incidentCode}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={evType}
                  onChange={(e) => setEvType(e.target.value)}
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                >
                  <option value="INVESTIGATION_NOTE">조사 기록</option>
                  <option value="MANUFACTURER_INQUIRY">제조소 조사 요청</option>
                  <option value="MANUFACTURER_REPLY">제조소 회신</option>
                  <option value="CAPA_REQUEST">시정·예방조치 요청</option>
                  <option value="CAPA_RESULT">조치 결과 확인</option>
                  <option value="CLOSED">사건 종결</option>
                  <option value="REOPENED">사건 재개</option>
                </select>
                <select
                  value={evNextStatus}
                  onChange={(e) => setEvNextStatus(e.target.value)}
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                >
                  <option value="">상태 유지</option>
                  <option value="INVESTIGATING">조사 중</option>
                  <option value="ACTION_IN_PROGRESS">조치 중</option>
                  <option value="CLOSED">종결</option>
                  <option value="REOPENED">재개</option>
                </select>
              </div>
              <input
                type="text"
                placeholder="제목 (예: 제조소 1차 회신 접수)"
                value={evTitle}
                onChange={(e) => setEvTitle(e.target.value)}
                className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              />
              <textarea
                placeholder="내용 및 근거 *"
                value={evContent}
                onChange={(e) => setEvContent(e.target.value)}
                rows={2}
                className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              />
              <input
                type="text"
                placeholder="증빙 경로/문서 참조 (선택)"
                value={evEvidence}
                onChange={(e) => setEvEvidence(e.target.value)}
                className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              />
              {(evType === "CLOSED" || evNextStatus === "CLOSED") && (
                <div className="grid grid-cols-2 gap-1.5 rounded border border-amber-200 bg-amber-50 p-2">
                  <input
                    type="text"
                    placeholder="영향 범위/확인 한계 *"
                    value={impactScope}
                    onChange={(e) => setImpactScope(e.target.value)}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  />
                  <input
                    type="text"
                    placeholder="조사 결과 *"
                    value={invSummary}
                    onChange={(e) => setInvSummary(e.target.value)}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  />
                  <input
                    type="text"
                    placeholder="조치 결과 *"
                    value={actSummary}
                    onChange={(e) => setActSummary(e.target.value)}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  />
                  <input
                    type="text"
                    placeholder="미완료 항목 처리 근거 *"
                    value={unresDisp}
                    onChange={(e) => setUnresDisp(e.target.value)}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  />
                </div>
              )}
              <button
                type="submit"
                disabled={busy}
                className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                이력 저장
              </button>
              <div className="mt-2 max-h-36 space-y-1 overflow-y-auto border-t border-slate-200 pt-2 text-[11px]">
                {selectedIncident.events.map((ev) => (
                  <div key={ev.id} className="rounded bg-white px-2 py-1 text-slate-700">
                    <span className="font-bold text-indigo-700">[{ev.eventType}]</span> {ev.title} — {ev.content}{" "}
                    <span className="text-slate-400">({ev.recordedBy})</span>
                  </div>
                ))}
              </div>
            </form>
          )}
        </div>
      )}

      {tab === "ACTUAL_RECALL" && (
        <div className="mt-3 space-y-3">
          <form onSubmit={initiateActualRecall} className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 md:grid-cols-4">
            <select
              value={selectedIncidentId}
              onChange={(e) => setSelectedIncidentId(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            >
              {incidents.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.incidentCode} ({i.normalizedLotNo ?? i.itemCode})
                </option>
              ))}
            </select>
            <input
              type="date"
              value={initAsOfDate}
              onChange={(e) => setInitAsOfDate(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            />
            <input
              type="text"
              placeholder="실제 회수 개시 근거 *"
              value={initReason}
              onChange={(e) => setInitReason(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            />
            <button
              type="submit"
              disabled={busy || !selectedIncidentId}
              className="rounded bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              실제 회수 개시
            </button>
          </form>

          {selectedCase && (
            <div className="space-y-3 rounded-lg border border-slate-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="font-bold text-slate-900">
                  {selectedCase.recallNo} · LOT {selectedCase.normalizedLotNo} · 상태 {selectedCase.status} ·{" "}
                  <span className={selectedCase.fullyRecovered ? "text-emerald-700" : "text-amber-700"}>
                    전량 회수: {selectedCase.fullyRecovered ? "예" : "아니오"}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-600">
                  {selectedCase.summary.unitSummaries
                    .map(
                      (u) =>
                        `${u.unit}: 출하 ${u.totalShippedQty} / 대상 ${u.confirmedTargetQty} / 입고 ${u.effectiveRecoveredQty} / 미회수 ${u.unrecoveredQty}`
                    )
                    .join(" | ")}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] text-slate-600">
                    <tr>
                      <th className="px-2 py-1.5">거래처</th>
                      <th className="px-2 py-1.5">연락처</th>
                      <th className="px-2 py-1.5 text-right">원출하량</th>
                      <th className="px-2 py-1.5 text-right">확정 대상량</th>
                      <th className="px-2 py-1.5 text-right">유효 입고</th>
                      <th className="px-2 py-1.5 text-right">미회수</th>
                      <th className="px-2 py-1.5">진행 상태</th>
                      <th className="px-2 py-1.5 text-right">대상량 확정</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedCase.customers.map((cu) => (
                      <tr key={cu.id}>
                        <td className="px-2 py-1.5 font-medium">
                          {cu.customerName}{" "}
                          <span className="font-mono text-[10px] text-slate-500">
                            ({cu.customerCode ?? "미확정"})
                          </span>
                          {cu.manualReturnRef && (
                            <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] text-amber-800">
                              수기반품:{cu.manualReturnRef}
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-[11px]">
                          {cu.contactStatus === "UNREGISTERED" ? (
                            <span className="text-rose-600">연락처 미등록</span>
                          ) : (
                            cu.contactSummary ?? "등록됨"
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono">
                          {cu.shippedQty} {cu.unit}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono">
                          {cu.confirmedTargetQty === null ? (
                            <span className="text-amber-700">미확정</span>
                          ) : (
                            `${cu.confirmedTargetQty} ${cu.unit}`
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono text-emerald-700">
                          {cu.effectiveRecoveredQty} {cu.unit}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono text-rose-700">
                          {cu.unrecoveredQty === null ? "-" : `${cu.unrecoveredQty} ${cu.unit}`}
                        </td>
                        <td className="px-2 py-1.5 text-[11px]">
                          {PROGRESS_LABEL[cu.progressStatus] ?? cu.progressStatus}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          <button
                            type="button"
                            disabled={busy || selectedCase.status === "CLOSED"}
                            onClick={() => {
                              setEditingCustomerId(cu.id);
                              setCustTargetQty(
                                cu.confirmedTargetQty !== null
                                  ? String(cu.confirmedTargetQty)
                                  : String(cu.shippedQty)
                              );
                              setCustProgressStatus(cu.progressStatus || "RECOVERING");
                              setCustUnrecoveredReason("");
                              setCustNote("");
                              setCustActionError(null);
                            }}
                            className="rounded border border-indigo-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-40"
                          >
                            대상량 확정
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {editingCustomerId && selectedCase.status !== "CLOSED" && (
                <form
                  onSubmit={submitCustomerTargetConfirm}
                  className="space-y-2 rounded border border-indigo-200 bg-indigo-50/60 p-2.5 text-xs"
                >
                  <div className="font-bold text-indigo-900">
                    거래처 대상량 확정 및 진행 기록
                  </div>
                  <div className="grid gap-2 md:grid-cols-4">
                    <input
                      type="number"
                      min={0}
                      step="any"
                      placeholder="확정 대상량"
                      value={custTargetQty}
                      onChange={(e) => setCustTargetQty(e.target.value)}
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    />
                    <select
                      value={custProgressStatus}
                      onChange={(e) => setCustProgressStatus(e.target.value)}
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    >
                      <option value="CONTACTING">연락·확인 중</option>
                      <option value="RECOVERING">회수 진행</option>
                      <option value="COMPLETED">처리 완료</option>
                    </select>
                    <input
                      type="text"
                      placeholder="미회수 사유 (선택)"
                      value={custUnrecoveredReason}
                      onChange={(e) => setCustUnrecoveredReason(e.target.value)}
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    />
                    <input
                      type="text"
                      required
                      placeholder="확인 근거 / 메모 *"
                      value={custNote}
                      onChange={(e) => setCustNote(e.target.value)}
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      확정 저장
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingCustomerId(null)}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-600"
                    >
                      취소
                    </button>
                  </div>
                  {custActionError && (
                    <p className="text-xs font-medium text-rose-700">{custActionError}</p>
                  )}
                </form>
              )}

              <form onSubmit={submitSplitReceipt} className="space-y-2 rounded border border-slate-200 bg-slate-50 p-2">
                <div className="grid gap-2 md:grid-cols-6">
                  <select
                    value={rcptCustomerId}
                    onChange={(e) => setRcptCustomerId(e.target.value)}
                    disabled={selectedCase.status === "CLOSED"}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                  >
                    <option value="">고객 선택</option>
                    {selectedCase.customers.map((cu) => (
                      <option key={cu.id} value={cu.id}>
                        {cu.customerName} ({cu.unit})
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    value={rcptDate}
                    onChange={(e) => setRcptDate(e.target.value)}
                    disabled={selectedCase.status === "CLOSED"}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                  />
                  <input
                    type="number"
                    placeholder="입고 수량"
                    value={rcptQty}
                    onChange={(e) => setRcptQty(e.target.value)}
                    disabled={selectedCase.status === "CLOSED"}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                  />
                  <input
                    type="text"
                    placeholder="입고처"
                    value={rcptWarehouse}
                    onChange={(e) => setRcptWarehouse(e.target.value)}
                    disabled={selectedCase.status === "CLOSED"}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                  />
                  <input
                    type="text"
                    placeholder="인수 증빙"
                    value={rcptEvidence}
                    onChange={(e) => setRcptEvidence(e.target.value)}
                    disabled={selectedCase.status === "CLOSED"}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={busy || selectedCase.status === "CLOSED"}
                    className="rounded bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    분할 입고 기록
                  </button>
                </div>
                {rcptOverPrompt && (
                  <div className="space-y-1.5 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950">
                    <p className="font-medium">{rcptOverPrompt}</p>
                    <input
                      type="text"
                      placeholder="기준 수량 초과 예외 입고 사유 입력 후 다시 '분할 입고 기록' 클릭"
                      value={rcptOverReason}
                      onChange={(e) => setRcptOverReason(e.target.value)}
                      className="w-full rounded border border-amber-300 bg-white px-2 py-1 text-xs"
                    />
                  </div>
                )}
              </form>

              {selectedCase.status !== "CLOSED" && (
                <div className="grid gap-3 md:grid-cols-2">
                  <form
                    onSubmit={submitScopeChange}
                    className="space-y-2 rounded border border-slate-200 bg-slate-50 p-2.5 text-xs"
                  >
                    <div className="font-bold text-slate-800">범위 변경 (추가 출하 / 대상 제외)</div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <select
                        value={scopeChangeType}
                        onChange={(e) =>
                          setScopeChangeType(
                            e.target.value as "ADD_SHIPMENT" | "EXCLUDE_TARGET"
                          )
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                      >
                        <option value="ADD_SHIPMENT">추가 출하 반영</option>
                        <option value="EXCLUDE_TARGET">대상 거래처 제외</option>
                      </select>
                      {scopeChangeType === "ADD_SHIPMENT" ? (
                        <input
                          type="date"
                          value={scopeAsOfDate}
                          onChange={(e) => setScopeAsOfDate(e.target.value)}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                        />
                      ) : (
                        <select
                          value={scopeExcludeCustomerId}
                          onChange={(e) => setScopeExcludeCustomerId(e.target.value)}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                        >
                          <option value="">제외할 거래처 선택</option>
                          {selectedCase.customers.map((cu) => (
                            <option key={cu.id} value={cu.id}>
                              {cu.customerName} ({cu.shippedQty} {cu.unit})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        placeholder="범위 변경 사유 *"
                        value={scopeReason}
                        onChange={(e) => setScopeReason(e.target.value)}
                        className="flex-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="rounded border border-slate-400 bg-white px-3 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                      >
                        범위 변경
                      </button>
                    </div>
                    {scopeActionError && (
                      <p className="text-xs font-medium text-rose-700">{scopeActionError}</p>
                    )}
                  </form>

                  <form
                    onSubmit={submitCloseRecallCase}
                    className="space-y-2 rounded border border-rose-200 bg-rose-50/50 p-2.5 text-xs"
                  >
                    <div className="font-bold text-rose-900">실제 회수 종결</div>
                    <input
                      type="text"
                      required
                      placeholder="회수 종결 사유 *"
                      value={closeReason}
                      onChange={(e) => setCloseReason(e.target.value)}
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    />
                    <input
                      type="text"
                      placeholder="미회수 잔량/미확정 고객 후속 조치 근거 (미회수 존재 시 필수)"
                      value={closeDisposition}
                      onChange={(e) => setCloseDisposition(e.target.value)}
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded bg-rose-700 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
                    >
                      실제 회수 종결
                    </button>
                    {closeActionError && (
                      <p className="text-xs font-medium text-rose-700">{closeActionError}</p>
                    )}
                  </form>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === "MFDS" && (
        <div className="mt-3 space-y-3">
          <form onSubmit={submitMfdsReview} className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 md:grid-cols-5">
            <select
              value={mfdsDet}
              onChange={(e) => setMfdsDet(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            >
              <option value="NEEDS_REVIEW">검토 필요</option>
              <option value="REPORTABLE">신고 대상</option>
              <option value="NOT_REPORTABLE">비대상</option>
            </select>
            <input
              type="date"
              value={mfdsDueDate}
              onChange={(e) => setMfdsDueDate(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            />
            <input
              type="text"
              placeholder="기한 확인 근거 (기한 입력 시 필수)"
              value={mfdsDueBasis}
              onChange={(e) => setMfdsDueBasis(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            />
            <input
              type="text"
              placeholder="신고 검토 판단 근거 *"
              value={mfdsRationale}
              onChange={(e) => setMfdsRationale(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            />
            <button
              type="submit"
              disabled={busy || !selectedIncident}
              className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              신고 검토 저장
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 p-3">
            <select
              value={mfdsKind}
              onChange={(e) => setMfdsKind(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            >
              <option value="INTERNAL_REVIEW">내부 검토용 자료</option>
              <option value="INITIAL_SUBMISSION">최초 제출용 확정본</option>
              <option value="SUPPLEMENTAL">보완 제출용 확정본</option>
            </select>
            <button
              type="button"
              disabled={busy || !selectedIncident}
              onClick={() => void createMfdsSnapshot()}
              className="rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              보고 자료 확정본(버전) 생성
            </button>
            <span className="text-[11px] text-slate-500">
              검토 이력 {mfdsReviews.length}건 · 확정본 {mfdsSnapshots.length}건
            </span>
          </div>

          <div className="space-y-2">
            {mfdsSnapshots.map((s) => (
              <div key={s.id} className="rounded-lg border border-slate-200 p-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-slate-900">
                    {s.incidentCode} · v{s.versionNo} ({s.reportKind})
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold">
                      확정본
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        s.submitted
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {s.submitted ? `외부 제출 완료 (${s.submissions[0]?.receiptNo})` : "미제출 (외부 증빙 대기)"}
                    </span>
                  </div>
                </div>
                <div className="mt-1 font-mono text-[10px] text-slate-500">
                  기준시각 {s.asOfAt} · 해시 {s.snapshotHash.slice(0, 16)} · 작성 {s.createdBy}
                </div>
              </div>
            ))}
          </div>

          {mfdsSnapshots.length > 0 && (
            <form onSubmit={submitMfdsSubmission} className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 md:grid-cols-5">
              <select
                value={subSnapshotId}
                onChange={(e) => setSubSnapshotId(e.target.value)}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              >
                <option value="">제출 연결할 버전 선택</option>
                {mfdsSnapshots.map((s) => (
                  <option key={s.id} value={s.id} disabled={s.reportKind === "INTERNAL_REVIEW"}>
                    {s.incidentCode} v{s.versionNo}
                    {s.reportKind === "INTERNAL_REVIEW" ? " (내부검토·제출불가)" : ""}
                  </option>
                ))}
              </select>
              <input
                type="date"
                value={subDate}
                onChange={(e) => setSubDate(e.target.value)}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              />
              <input
                type="text"
                placeholder="접수번호 *"
                value={subReceiptNo}
                onChange={(e) => setSubReceiptNo(e.target.value)}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              />
              <input
                type="text"
                placeholder="접수 증빙 경로/파일명 *"
                value={subEvidence}
                onChange={(e) => setSubEvidence(e.target.value)}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              />
              <button
                type="submit"
                disabled={busy || !subSnapshotId}
                className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                외부 제출 증빙 연결
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
