"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Database,
  Download,
  FileSpreadsheet,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Upload,
} from "lucide-react";

interface M7Overview {
  manufacturers: {
    id: string;
    code: string;
    name: string;
    kind: string;
    ecountWarehouseCode: string;
    ruleSets: { id: string; versionNo: number; defaultType: string | null; _count: { rules: number } }[];
  }[];
  approverAssignment: {
    scope: string;
    approverId: string;
    deputyId: string | null;
    reviewerId: string | null;
  } | null;
  catalogSummary: {
    finishedCount: number;
    materialCount: number;
  };
  finishedItems: { id: string; ecountCode: string | null; name: string; spec: string | null }[];
  bomVersions: {
    id: string;
    finishedItemCode: string;
    versionNo: number;
    status: string;
    baseQty: number;
    effectiveFrom: string | null;
    sourceDoc: string;
    createdBy: string;
    createdAt: string;
    decidedAt: string | null;
    effectiveAt: string | null;
    lineCount: number;
  }[];
  uploadBatches: {
    id: string;
    fileName: string;
    status: string;
    uploadedBy: string;
    uploadedAt: string;
    rowCount: number;
    issueCount: number;
    versionCount: number;
  }[];
  productionOrders: {
    id: string;
    orderNo: string;
    orderedOn: string;
    createdBy: string;
    manufacturer: { id: string; code: string; name: string; ecountWarehouseCode: string };
    lines: {
      id: string;
      lineNo: number;
      finishedItemCode: string;
      orderQty: number;
      completedQty: number;
      dueDate: string;
      status: string;
      confirmedAt: string | null;
      confirmedBy: string | null;
      activeSnapshotId: string | null;
      activeSnapshotLineCount: number;
      completions: {
        id: string;
        seq: number;
        qty: number;
        cumulativeQty: number;
        completedOn: string;
        sourceKey: string;
        lotNo: string | null;
        enteredBy: string;
      }[];
    }[];
  }[];
  latestMrpRun: {
    id: string;
    runAt: string;
    runBy: string;
    inputHash: string;
    resultHash: string;
    lines: {
      id: string;
      materialItemCode: string;
      manufacturerId: string;
      grossOpen: string;
      projectedStock: string;
      openPurchase: string;
      netRequirement: string;
      suggestedQty: string;
      needDate: string | null;
      orderByDate: string | null;
      urgent: boolean;
    }[];
  } | null;
  openPurchases: {
    materialItemCode: string;
    manufacturerId: string;
    openQty: string;
    expectedDate: string;
  }[];
  postings: {
    id: string;
    completionId: string;
    materialItemCode: string;
    warehouseCode: string;
    qty: string;
    unit: string;
    postingDate: string;
    status: string;
    exportBatchId: string | null;
  }[];
  exportBatches: {
    id: string;
    fileSha256: string;
    rowCount: number;
    createdBy: string;
    createdAt: string;
    confirmedAt: string | null;
    confirmedBy: string | null;
  }[];
  issues: {
    id: string;
    kind: string;
    materialItemCode: string;
    warehouseCode: string;
    expectedQty: string | null;
    actualQty: string | null;
    diffQty: string | null;
    status: string;
    openedAt: string;
  }[];
}

type SubTab = "bom" | "mrp" | "deductions";

const STATUS_BADGE: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-700",
  APPROVED: "bg-sky-100 text-sky-800",
  EFFECTIVE: "bg-emerald-100 text-emerald-800",
  SUPERSEDED: "bg-slate-100 text-slate-500",
  REJECTED: "bg-rose-100 text-rose-800",
  DISCARDED: "bg-slate-100 text-slate-400",
  CONFIRMED: "bg-indigo-100 text-indigo-800",
  IN_PRODUCTION: "bg-amber-100 text-amber-800",
  COMPLETED: "bg-emerald-100 text-emerald-800",
  PENDING_EXPORT: "bg-amber-100 text-amber-800",
  EXPORTED: "bg-sky-100 text-sky-800",
  CONFIRMED_IN_ECOUNT: "bg-emerald-100 text-emerald-800",
  OPEN: "bg-rose-100 text-rose-800",
  RESOLVED: "bg-emerald-100 text-emerald-800",
};

interface Props {
  onNotify: (msg: { type: "ok" | "err"; text: string } | null) => void;
}

export function M7WorkbenchPanel({ onNotify }: Props) {
  const [data, setData] = useState<M7Overview | null>(null);
  const [loading, setLoading] = useState(false);
  const [subTab, setSubTab] = useState<SubTab>("bom");
  const [actorId, setActorId] = useState<string>("scm-staff");

  // New production order form
  const [poNo, setPoNo] = useState(`PROD-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-01`);
  const [mfrId, setMfrId] = useState("");
  const [fgCode, setFgCode] = useState("");
  const [orderQty, setOrderQty] = useState("1000");
  const [dueDate, setDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 21);
    return d.toISOString().slice(0, 10);
  });

  // Inline completion inputs by lineId
  const [compQtyMap, setCompQtyMap] = useState<Record<string, string>>({});

  const loadOverview = useCallback(async () => {
    const res = await fetch("/api/m7/overview", { cache: "no-store" });
    if (!res.ok) return;
    const json = (await res.json()) as M7Overview;
    setData(json);
    if (!mfrId && json.manufacturers.length > 0) {
      setMfrId(json.manufacturers[0].id);
    }
    const effectiveFg = json.bomVersions.find((v) => v.status === "EFFECTIVE")?.finishedItemCode;
    if (!fgCode || (effectiveFg && !json.bomVersions.some((v) => v.status === "EFFECTIVE" && v.finishedItemCode === fgCode))) {
      const nextFg = effectiveFg ?? json.finishedItems[0]?.ecountCode ?? "";
      if (nextFg) setFgCode(nextFg);
    }
  }, [mfrId, fgCode]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const m7Headers = (extra?: Record<string, string>) => ({
    "x-m7-user-id": actorId,
    ...(extra ?? {}),
  });

  const handleBootstrap = async () => {
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch("/api/m7/master/bootstrap", {
        method: "POST",
        headers: m7Headers(),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "초기화 실패");
      onNotify({
        type: "ok",
        text: `M7 기준정보 초기화 완료 — 제조소 ${json.summary.manufacturersUpserted}곳, ECOUNT 품목 ${json.summary.itemsUpserted}건 반영`,
      });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "초기화 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleBomUpload = async (file: File | undefined) => {
    if (!file) return;
    setLoading(true);
    onNotify(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/m7/bom/upload", {
        method: "POST",
        headers: m7Headers(),
        body: fd,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "BOM 업로드 실패");
      onNotify({
        type: json.status === "REJECTED" ? "err" : "ok",
        text: `BOM 업로드 완료 (${json.status}) — 신규 버전 ${json.createdVersionIds?.length ?? 0}건${json.reused ? " (동일 파일 재사용)" : ""}`,
      });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "BOM 업로드 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleApproveBom = async (versionId: string, decision: "APPROVE" | "REJECT" | "APPLY") => {
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch(`/api/m7/bom/versions/${versionId}/approve`, {
        method: "POST",
        headers: m7Headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          decision,
          comment:
            decision === "APPROVE"
              ? "웹 워크벤치 승인"
              : decision === "APPLY"
                ? "웹 워크벤치 즉시 적용"
                : "웹 워크벤치 반려",
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "승인/반려/적용 처리 실패");
      onNotify({
        type: "ok",
        text: `BOM 버전 ${
          decision === "APPROVE" ? "승인" : decision === "APPLY" ? "즉시 적용(EFFECTIVE)" : "반려"
        } 완료 (${actorId})`,
      });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "승인 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleActivateBoms = async () => {
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch("/api/m7/bom/activate", {
        method: "POST",
        headers: m7Headers(),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "활성화 실패");
      onNotify({
        type: "ok",
        text: `적용일 도래 BOM 활성화 완료: ${json.activatedCount}건`,
      });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "활성화 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleCreateProdOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch("/api/m7/production-orders", {
        method: "POST",
        headers: m7Headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          orderNo: poNo,
          manufacturerId: mfrId,
          finishedItemCode: fgCode,
          orderQty: Number(orderQty),
          dueDate,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "생산발주 등록 실패");
      onNotify({ type: "ok", text: `생산발주 ${poNo} 등록 완료 (DRAFT)` });
      setPoNo(`PROD-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${Math.floor(10 + Math.random() * 89)}`);
      await loadOverview();
    } catch (err) {
      onNotify({ type: "err", text: err instanceof Error ? err.message : "생산발주 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmLine = async (lineId: string) => {
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch(`/api/m7/production-lines/${lineId}/confirm`, {
        method: "POST",
        headers: m7Headers(),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "라인 확정 실패");
      onNotify({
        type: "ok",
        text: `생산발주 라인 확정 완료 — 소요 스냅숏 ${json.lines?.length ?? 0}행 고정`,
      });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "라인 확정 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleRegisterCompletion = async (lineId: string) => {
    const qty = Number(compQtyMap[lineId] || "0");
    if (!Number.isInteger(qty) || qty === 0) {
      onNotify({ type: "err", text: "완료 수량(0이 아닌 정수)을 입력하세요." });
      return;
    }
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch(`/api/m7/production-lines/${lineId}/completions`, {
        method: "POST",
        headers: m7Headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          qty,
          completedOn: new Date().toISOString().slice(0, 10),
          sourceKey: `UI-${lineId.slice(-6)}-${Date.now()}`,
          lotNo: `LOT-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "생산완료 등록 실패");
      onNotify({
        type: "ok",
        text: `생산완료 ${qty.toLocaleString("ko-KR")}EA 등록 — 사급 차감 전기 ${json.postings?.length ?? 0}건 생성`,
      });
      setCompQtyMap((prev) => ({ ...prev, [lineId]: "" }));
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "생산완료 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleRunMrp = async () => {
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch("/api/m7/mrp/run", {
        method: "POST",
        headers: m7Headers(),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "MRP 실행 실패");
      onNotify({
        type: "ok",
        text: `MRP 네팅 실행 완료 — 산출 자재 ${json.lines?.length ?? 0}건 (해시: ${String(json.resultHash || "").slice(0, 10)})`,
      });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "MRP 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleExportDeductions = async () => {
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch("/api/m7/deductions/export", {
        method: "POST",
        headers: m7Headers(),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || "차감 엑셀 생성 실패");
      }
      const blob = await res.blob();
      const batchId = res.headers.get("X-Export-Batch-Id") || "deductions";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ecount-deduction-${batchId}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify({ type: "ok", text: `ECOUNT 사급재고 차감 엑셀 다운로드 완료 (${batchId})` });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "차감 엑셀 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmExport = async (batchId: string) => {
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch(`/api/m7/deductions/${batchId}/confirm`, {
        method: "POST",
        headers: m7Headers(),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "반영 확인 실패");
      onNotify({ type: "ok", text: `ECOUNT 반영 완료 확인 처리됨 (${batchId})` });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "반영 확인 오류" });
    } finally {
      setLoading(false);
    }
  };

  const mfrNameById = new Map((data?.manufacturers ?? []).map((m) => [m.id, `${m.name} (${m.code})`]));
  const effectiveBomCount = (data?.bomVersions ?? []).filter((v) => v.status === "EFFECTIVE").length;
  const pendingPostingCount = (data?.postings ?? []).filter((p) => p.status === "PENDING_EXPORT").length;

  return (
    <div className="space-y-4">
      {/* M7 Header Control Strip */}
      <div className="rounded-xl border border-violet-200 bg-white p-4 shadow-xs">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded bg-violet-100 px-2 py-0.5 text-[11px] font-bold text-violet-800">
                M7-1 · M7-2
              </span>
              <h2 className="text-base font-bold text-slate-900">
                BOM 버전 승인 · MRP 소요량 네팅 · WT 사급재고 차감
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              사급 미입고 잔량은 명세서 배분(Allocation)이 아닌 <strong>세종 입고 확인(Receipt) 수량</strong> 기준으로만 차감됩니다.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs">
              <ShieldCheck className="h-3.5 w-3.5 text-violet-600" />
              <span className="font-semibold text-slate-600">작업자(FF-02):</span>
              <select
                value={actorId}
                onChange={(e) => setActorId(e.target.value)}
                className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-semibold text-slate-800"
              >
                <option value="scm-staff">scm-staff (작성·실행)</option>
                <option value="scm-lead">scm-lead (승인자)</option>
                <option value="scm-deputy">scm-deputy (대리 승인자)</option>
              </select>
            </div>

            <button
              type="button"
              disabled={loading}
              onClick={handleBootstrap}
              className="inline-flex items-center gap-1.5 rounded-lg border border-violet-300 bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-800 hover:bg-violet-100 disabled:opacity-50"
            >
              <Database className="h-3.5 w-3.5" />
              M7 기준정보 초기화(실데이터)
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={loadOverview}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              새로고침
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-5">
          <div>
            <p className="text-[11px] text-slate-500">제조소 / 품목(완·자)</p>
            <p className="text-sm font-bold text-slate-900">
              {data?.manufacturers.length ?? 0}곳 · {data?.catalogSummary.finishedCount ?? 0}/
              {data?.catalogSummary.materialCount ?? 0}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">BOM 버전 (적용중/전체)</p>
            <p className="text-sm font-bold text-emerald-700">
              {effectiveBomCount} / {data?.bomVersions.length ?? 0}건
            </p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">생산발주</p>
            <p className="text-sm font-bold text-slate-900">{data?.productionOrders.length ?? 0}건</p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">미입고 사급발주 (입고 기준)</p>
            <p className="text-sm font-bold text-indigo-700">{data?.openPurchases.length ?? 0}건</p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">차감 대기 / 오픈 예외</p>
            <p className="text-sm font-bold">
              <span className="text-amber-700">{pendingPostingCount}건</span>
              <span className="mx-1 text-slate-300">/</span>
              <span className="text-rose-600">
                {(data?.issues ?? []).filter((i) => i.status === "OPEN").length}건
              </span>
            </p>
          </div>
        </div>
      </div>

      {/* Sub-tab Switcher */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ["bom", `1. BOM 업로드·승인 (${data?.bomVersions.length ?? 0})`],
            ["mrp", `2. 생산발주·MRP 네팅 (${data?.productionOrders.length ?? 0})`],
            ["deductions", `3. 사급재고 차감·예외 (${data?.postings.length ?? 0})`],
          ] as [SubTab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSubTab(key)}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              subTab === key
                ? "bg-violet-600 text-white shadow-xs"
                : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* SUB-TAB 1: BOM UPLOAD & APPROVAL */}
      {subTab === "bom" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <div>
              <h3 className="text-sm font-bold text-slate-900">BOM 양식 업로드 (.xlsx)</h3>
              <p className="text-xs text-slate-500">
                업로드 시 파일·행 검증 후 완제품별 <code>DRAFT</code> 버전을 생성합니다. 승인은 작성자와 다른 승인자(FF-02)로 전환해 실행하세요.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-700">
                <Upload className="h-3.5 w-3.5" />
                <span>BOM 엑셀 업로드</span>
                <input
                  type="file"
                  accept=".xlsx"
                  className="hidden"
                  disabled={loading}
                  onChange={(e) => {
                    handleBomUpload(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>

              <button
                type="button"
                disabled={loading}
                onClick={handleActivateBoms}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                적용일 도래 BOM 활성화
              </button>
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="border-b border-slate-100 px-4 py-3">
              <h4 className="text-xs font-bold text-slate-700">BOM 버전 목록</h4>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2">완제품 품번</th>
                    <th className="px-3 py-2">버전</th>
                    <th className="px-3 py-2">상태</th>
                    <th className="px-3 py-2 text-right">기준수량</th>
                    <th className="px-3 py-2 text-right">자재 행</th>
                    <th className="px-3 py-2">적용 시작일</th>
                    <th className="px-3 py-2">작성자</th>
                    <th className="px-3 py-2">승인 액션</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.bomVersions ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                        등록된 BOM 버전이 없습니다. 먼저 &quot;M7 기준정보 초기화&quot; 후 BOM 엑셀을 업로드하세요.
                      </td>
                    </tr>
                  ) : (
                    (data?.bomVersions ?? []).map((v) => (
                      <tr key={v.id} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                          {v.finishedItemCode}
                        </td>
                        <td className="px-3 py-2">v{v.versionNo}</td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                              STATUS_BADGE[v.status] ?? "bg-slate-100 text-slate-700"
                            }`}
                          >
                            {v.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right">{v.baseQty.toLocaleString("ko-KR")}</td>
                        <td className="px-3 py-2 text-right">{v.lineCount}</td>
                        <td className="px-3 py-2">{v.effectiveFrom ?? "-"}</td>
                        <td className="px-3 py-2 text-slate-600">{v.createdBy}</td>
                        <td className="px-3 py-2">
                          {v.status === "DRAFT" ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={loading}
                                onClick={() => handleApproveBom(v.id, "APPROVE")}
                                className="rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                승인
                              </button>
                              <button
                                type="button"
                                disabled={loading}
                                onClick={() => handleApproveBom(v.id, "REJECT")}
                                className="rounded border border-rose-300 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                              >
                                반려
                              </button>
                            </div>
                          ) : v.status === "APPROVED" ? (
                            <button
                              type="button"
                              disabled={loading}
                              onClick={() => handleApproveBom(v.id, "APPLY")}
                              className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                            >
                              즉시 적용
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              {v.effectiveAt ? `적용됨 (${v.effectiveAt.slice(0, 10)})` : "-"}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: PRODUCTION ORDERS & MRP */}
      {subTab === "mrp" && (
        <div className="space-y-4">
          {/* Create Production Order Form */}
          <form
            onSubmit={handleCreateProdOrder}
            className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
          >
            <h3 className="mb-3 flex items-center gap-1.5 text-sm font-bold text-slate-900">
              <Plus className="h-4 w-4 text-violet-600" />
              신규 생산발주 등록 (DRAFT)
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">생산발주번호</label>
                <input
                  type="text"
                  value={poNo}
                  onChange={(e) => setPoNo(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  required
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">제조소</label>
                <select
                  value={mfrId}
                  onChange={(e) => setMfrId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  required
                >
                  <option value="">선택...</option>
                  {(data?.manufacturers ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.code})
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-semibold text-slate-600">완제품 품번</label>
                <input
                  type="text"
                  list="m7-finished-items"
                  value={fgCode}
                  onChange={(e) => setFgCode(e.target.value)}
                  placeholder="예: MJPI000301C1"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                  required
                />
                <datalist id="m7-finished-items">
                  {(data?.finishedItems ?? []).map((it) => (
                    <option key={it.id} value={it.ecountCode ?? ""}>
                      {it.name}
                    </option>
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">발주수량 (EA)</label>
                <input
                  type="number"
                  min={1}
                  value={orderQty}
                  onChange={(e) => setOrderQty(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  required
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">납기일</label>
                <div className="mt-1 flex gap-1.5">
                  <input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
                    required
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    className="shrink-0 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
                  >
                    등록
                  </button>
                </div>
              </div>
            </div>
          </form>

          {/* Production Order Lines Table */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <h4 className="text-xs font-bold text-slate-700">생산발주 라인 · 확정 스냅숏 · 생산완료</h4>
              <button
                type="button"
                disabled={loading}
                onClick={handleRunMrp}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                MRP 소요량 네팅 실행
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2">발주번호</th>
                    <th className="px-3 py-2">제조소</th>
                    <th className="px-3 py-2">완제품 품번</th>
                    <th className="px-3 py-2 text-right">발주 / 완료</th>
                    <th className="px-3 py-2">납기일</th>
                    <th className="px-3 py-2">상태</th>
                    <th className="px-3 py-2">스냅숏</th>
                    <th className="px-3 py-2">실행 액션</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.productionOrders ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                        등록된 생산발주가 없습니다. 위 양식에서 생산발주를 등록하세요.
                      </td>
                    </tr>
                  ) : (
                    (data?.productionOrders ?? []).flatMap((po) =>
                      po.lines.map((l) => (
                        <tr key={l.id} className="hover:bg-slate-50/60">
                          <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                            {po.orderNo}-{l.lineNo}
                          </td>
                          <td className="px-3 py-2">{po.manufacturer.name}</td>
                          <td className="px-3 py-2 font-mono">{l.finishedItemCode}</td>
                          <td className="px-3 py-2 text-right">
                            {l.orderQty.toLocaleString("ko-KR")} /{" "}
                            <span className="font-semibold text-emerald-700">
                              {l.completedQty.toLocaleString("ko-KR")}
                            </span>
                          </td>
                          <td className="px-3 py-2">{l.dueDate}</td>
                          <td className="px-3 py-2">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                STATUS_BADGE[l.status] ?? "bg-slate-100 text-slate-700"
                              }`}
                            >
                              {l.status}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-slate-600">
                            {l.activeSnapshotId ? `ACTIVE (${l.activeSnapshotLineCount}행)` : "미고정"}
                          </td>
                          <td className="px-3 py-2">
                            {l.status === "DRAFT" ? (
                              <button
                                type="button"
                                disabled={loading}
                                onClick={() => handleConfirmLine(l.id)}
                                className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                              >
                                라인 확정 (승인자)
                              </button>
                            ) : l.status === "CONFIRMED" || l.status === "IN_PRODUCTION" ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="number"
                                  placeholder="완료 EA"
                                  value={compQtyMap[l.id] ?? ""}
                                  onChange={(e) =>
                                    setCompQtyMap((prev) => ({ ...prev, [l.id]: e.target.value }))
                                  }
                                  className="w-24 rounded border border-slate-300 px-2 py-1 text-xs"
                                />
                                <button
                                  type="button"
                                  disabled={loading}
                                  onClick={() => handleRegisterCompletion(l.id)}
                                  className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                                >
                                  완료 등록
                                </button>
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-400">완료됨</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Latest MRP Result Table */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
              <div className="flex items-center gap-2">
                <Boxes className="h-4 w-4 text-indigo-600" />
                <h4 className="text-xs font-bold text-slate-700">최근 MRP 네팅 결과</h4>
              </div>
              {data?.latestMrpRun && (
                <span className="font-mono text-[11px] text-slate-500">
                  실행: {data.latestMrpRun.runAt.slice(0, 16).replace("T", " ")} ({data.latestMrpRun.runBy}) · hash{" "}
                  {data.latestMrpRun.resultHash.slice(0, 10)}
                </span>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2">자재 품번</th>
                    <th className="px-3 py-2">제조소</th>
                    <th className="px-3 py-2 text-right">잔여 소요</th>
                    <th className="px-3 py-2 text-right">예상 재고</th>
                    <th className="px-3 py-2 text-right">미입고 사급(입고기준)</th>
                    <th className="px-3 py-2 text-right">순소요</th>
                    <th className="px-3 py-2 text-right">발주 권고</th>
                    <th className="px-3 py-2">필요일 / 발주마감</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!data?.latestMrpRun || data.latestMrpRun.lines.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                        실행된 MRP 결과가 없습니다. 생산발주 라인을 확정한 뒤 &quot;MRP 소요량 네팅 실행&quot;을 누르세요.
                      </td>
                    </tr>
                  ) : (
                    data.latestMrpRun.lines.map((l) => (
                      <tr key={l.id} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                          {l.materialItemCode}
                        </td>
                        <td className="px-3 py-2">{mfrNameById.get(l.manufacturerId) ?? l.manufacturerId}</td>
                        <td className="px-3 py-2 text-right">{Number(l.grossOpen).toLocaleString("ko-KR")}</td>
                        <td className="px-3 py-2 text-right">{Number(l.projectedStock).toLocaleString("ko-KR")}</td>
                        <td className="px-3 py-2 text-right font-semibold text-indigo-700">
                          {Number(l.openPurchase).toLocaleString("ko-KR")}
                        </td>
                        <td className="px-3 py-2 text-right font-bold text-rose-700">
                          {Number(l.netRequirement).toLocaleString("ko-KR")}
                        </td>
                        <td className="px-3 py-2 text-right font-bold text-violet-700">
                          {Number(l.suggestedQty).toLocaleString("ko-KR")}
                        </td>
                        <td className="px-3 py-2">
                          <span>{l.needDate ?? "-"}</span>
                          {l.orderByDate && (
                            <span className="ml-1.5 text-slate-500">({l.orderByDate})</span>
                          )}
                          {l.urgent && (
                            <span className="ml-1.5 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                              긴급
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 3: CONSUMPTION DEDUCTIONS & RECONCILIATION ISSUES */}
      {subTab === "deductions" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <div>
              <h3 className="text-sm font-bold text-slate-900">WT 사급재고 차감 엑셀 내보내기 (ECOUNT)</h3>
              <p className="text-xs text-slate-500">
                SCM은 ECOUNT를 직접 수정하지 않고 차감 엑셀을 생성합니다(FF-19). ECOUNT 업로드 후 아래에서 반영 완료를 확인하세요.
              </p>
            </div>
            <button
              type="button"
              disabled={loading || pendingPostingCount === 0}
              onClick={handleExportDeductions}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              ECOUNT 차감 엑셀 다운로드 ({pendingPostingCount}건 대기)
            </button>
          </div>

          {/* Export Batches */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="border-b border-slate-100 px-4 py-3">
              <h4 className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                차감 엑셀 내보내기 배치 이력
              </h4>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2">배치 ID</th>
                    <th className="px-3 py-2 text-right">행 수</th>
                    <th className="px-3 py-2">생성자 / 일시</th>
                    <th className="px-3 py-2">ECOUNT 반영 상태</th>
                    <th className="px-3 py-2">액션</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.exportBatches ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                        내보낸 차감 엑셀 배치가 없습니다.
                      </td>
                    </tr>
                  ) : (
                    (data?.exportBatches ?? []).map((b) => (
                      <tr key={b.id} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2 font-mono text-[11px]">{b.id}</td>
                        <td className="px-3 py-2 text-right">{b.rowCount}</td>
                        <td className="px-3 py-2">
                          {b.createdBy} · {b.createdAt.slice(0, 16).replace("T", " ")}
                        </td>
                        <td className="px-3 py-2">
                          {b.confirmedAt ? (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                              반영 완료 ({b.confirmedBy})
                            </span>
                          ) : (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                              미확인 (EXPORTED)
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          {!b.confirmedAt ? (
                            <button
                              type="button"
                              disabled={loading}
                              onClick={() => handleConfirmExport(b.id)}
                              className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                            >
                              ECOUNT 반영 완료 확인
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              {b.confirmedAt.slice(0, 16).replace("T", " ")}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Consumption Postings */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="border-b border-slate-100 px-4 py-3">
              <h4 className="text-xs font-bold text-slate-700">사급재고 차감 전기 내역 (Append-Only)</h4>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2">전기일</th>
                    <th className="px-3 py-2">창고코드</th>
                    <th className="px-3 py-2">자재 품번</th>
                    <th className="px-3 py-2 text-right">차감 수량</th>
                    <th className="px-3 py-2">단위</th>
                    <th className="px-3 py-2">상태</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.postings ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-slate-400">
                        생성된 차감 전기가 없습니다. 생산완료를 등록하면 자동 생성됩니다.
                      </td>
                    </tr>
                  ) : (
                    (data?.postings ?? []).map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2">{p.postingDate}</td>
                        <td className="px-3 py-2 font-mono">{p.warehouseCode}</td>
                        <td className="px-3 py-2 font-mono font-semibold">{p.materialItemCode}</td>
                        <td className="px-3 py-2 text-right font-semibold">
                          {Number(p.qty).toLocaleString("ko-KR")}
                        </td>
                        <td className="px-3 py-2">{p.unit}</td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                              STATUS_BADGE[p.status] ?? "bg-slate-100 text-slate-700"
                            }`}
                          >
                            {p.status}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Reconciliation Issues */}
          {(data?.issues ?? []).length > 0 && (
            <div className="overflow-hidden rounded-xl border border-rose-200 bg-white shadow-xs">
              <div className="border-b border-rose-100 bg-rose-50/60 px-4 py-3">
                <h4 className="flex items-center gap-1.5 text-xs font-bold text-rose-800">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  재고 대조·예외 알림 ({data?.issues.length}건)
                </h4>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <tr>
                      <th className="px-3 py-2">유형</th>
                      <th className="px-3 py-2">창고</th>
                      <th className="px-3 py-2">자재 품번</th>
                      <th className="px-3 py-2 text-right">예상 / 실재고</th>
                      <th className="px-3 py-2">상태</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(data?.issues ?? []).map((i) => (
                      <tr key={i.id}>
                        <td className="px-3 py-2 font-mono font-semibold text-rose-700">{i.kind}</td>
                        <td className="px-3 py-2 font-mono">{i.warehouseCode}</td>
                        <td className="px-3 py-2 font-mono">{i.materialItemCode}</td>
                        <td className="px-3 py-2 text-right">
                          {i.expectedQty ?? "-"} / {i.actualQty ?? "-"}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                              STATUS_BADGE[i.status] ?? "bg-slate-100 text-slate-700"
                            }`}
                          >
                            {i.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
