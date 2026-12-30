"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Scissors,
  Truck,
  Upload,
} from "lucide-react";
import { NoMaterialStockConfirm } from "@/components/m7/NoMaterialStockConfirm";
import { MarketReleaseWorkbench } from "@/components/quality/MarketReleaseWorkbench";
import { RecallWorkbench } from "@/components/quality/RecallWorkbench";
import { SalesReconAndSummaryPanel } from "@/components/logistics/SalesReconAndSummaryPanel";
import { kstDate, kstMonth } from "@/modules/m7/shared/time";

function useEnsureM7Session() {
  useEffect(() => {
    fetch("/api/m7/auth/session", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => {
        if (s && !s.authenticated && s.demoLoginEnabled) {
          void fetch("/api/m7/auth/session", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          });
        }
      })
      .catch(() => {});
  }, []);
}

/* ============================================================================
 * 1. 물류관리 > 창고이동 (세종 → 제조소) + ECOUNT 창고이동 엑셀
 * ==========================================================================*/
interface TransferRec {
  mrpRunLineId: string;
  materialItemCode: string;
  materialItemName: string;
  unit: string;
  manufacturerId: string;
  manufacturerName: string;
  toWarehouseCode: string;
  sejongUsableQty: string;
  transferSuggestedQty: string;
  needDate: string | null;
  alreadyCreated: boolean;
}

interface TransferItem {
  id: string;
  transferNo: string;
  fromWarehouseCode: string;
  toWarehouseCode: string;
  manufacturerName: string;
  materialItemCode: string;
  materialItemName: string | null;
  qty: string;
  unit: string;
  transferDate: string;
  status: string;
  note: string | null;
}

export function WarehouseTransferPanel() {
  useEnsureM7Session();
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [recs, setRecs] = useState<TransferRec[]>([]);
  const [mfrs, setMfrs] = useState<{ id: string; code: string; name: string; ecountWarehouseCode: string }[]>([]);
  const [selectedRecs, setSelectedRecs] = useState<Set<string>>(new Set());
  const [manualMfrId, setManualMfrId] = useState("");
  const [manualCode, setManualCode] = useState("");
  const [manualQty, setManualQty] = useState("");
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [diffOnlyByBatch, setDiffOnlyByBatch] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    const res = await fetch("/api/m7/transfers", { cache: "no-store" });
    if (!res.ok) return;
    const j = await res.json();
    setTransfers(j.transfers ?? []);
    setRecs(j.recommendations ?? []);
    setMfrs(j.manufacturers ?? []);
    setManualMfrId((prev) => prev || j.manufacturers?.[0]?.id || "");
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateFromMrp = async () => {
    if (selectedRecs.size === 0) return;
    setLoading(true);
    setNotice(null);
    try {
      const res = await fetch("/api/m7/transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mrpRunLineIds: [...selectedRecs] }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.message || "창고이동 지시 생성 실패");
      setNotice({ type: "ok", text: `세종→제조소 창고이동 지시 ${j.created?.length ?? 0}건 생성 완료 (중복 제외 ${j.skipped ?? 0}건).` });
      setSelectedRecs(new Set());
      await load();
    } catch (e) {
      setNotice({ type: "err", text: e instanceof Error ? e.message : "생성 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleManualCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setNotice(null);
    try {
      const res = await fetch("/api/m7/transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          manual: { manufacturerId: manualMfrId, materialItemCode: manualCode, qty: Number(manualQty) },
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.message || "수동 창고이동 등록 실패");
      setManualCode("");
      setManualQty("");
      setNotice({ type: "ok", text: "세종→제조소 창고이동 지시가 등록되었습니다." });
      await load();
    } catch (e) {
      setNotice({ type: "err", text: e instanceof Error ? e.message : "등록 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleExportEcount = async () => {
    setLoading(true);
    setNotice(null);
    try {
      const res = await fetch("/api/m7/transfers/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.message || "ECOUNT 창고이동 엑셀 생성 실패");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ECOUNT_창고이동_세종_${kstDate(new Date()).replace(/-/g, "")}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice({ type: "ok", text: "ECOUNT 창고이동 엑셀(.xlsx) 다운로드 완료." });
      await load();
    } catch (e) {
      setNotice({ type: "err", text: e instanceof Error ? e.message : "내보내기 오류" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <ArrowRightLeft className="h-4 w-4 text-indigo-600" />
              세종(W-SJ) → 제조소(뉴앤뉴·다이아제약) 창고이동
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              파이온텍 3PL 계약 해지 후 세종 보관창고의 사용가능 재고를 제조소로 이동하고 ECOUNT 창고이동 엑셀을 생성합니다.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || selectedRecs.size === 0}
              onClick={handleCreateFromMrp}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              MRP 이동 권고 {selectedRecs.size}건 지시 생성
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={handleExportEcount}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              ECOUNT 창고이동 엑셀 (.xlsx)
            </button>
          </div>
        </div>

        {notice && (
          <div
            className={`mt-3 rounded-lg border px-3 py-2 text-xs font-medium ${
              notice.type === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-rose-200 bg-rose-50 text-rose-900"
            }`}
          >
            {notice.text}
          </div>
        )}

        {/* MRP Transfer Recommendations */}
        <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="w-8 px-3 py-2">선택</th>
                <th className="px-3 py-2">자재</th>
                <th className="px-3 py-2">입고 제조소(창고)</th>
                <th className="px-3 py-2 text-right">세종 가용재고</th>
                <th className="px-3 py-2 text-right">이동 권고</th>
                <th className="px-3 py-2">필요일</th>
                <th className="px-3 py-2">상태</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {recs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                    현재 MRP 기준 세종→제조소 이동 권고가 없습니다. (세종 창고 현재고 반영 후 MRP 실행 시 자동 표시)
                  </td>
                </tr>
              ) : (
                recs.map((r) => (
                  <tr key={r.mrpRunLineId}>
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        disabled={r.alreadyCreated}
                        checked={selectedRecs.has(r.mrpRunLineId)}
                        onChange={(e) =>
                          setSelectedRecs((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(r.mrpRunLineId);
                            else next.delete(r.mrpRunLineId);
                            return next;
                          })
                        }
                      />
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-semibold text-slate-900">{r.materialItemName}</div>
                      <div className="font-mono text-[10px] text-slate-500">{r.materialItemCode}</div>
                    </td>
                    <td className="px-3 py-2">
                      {r.manufacturerName} ({r.toWarehouseCode})
                    </td>
                    <td className="px-3 py-2 text-right font-mono">{Number(r.sejongUsableQty).toLocaleString("ko-KR")}</td>
                    <td className="px-3 py-2 text-right font-mono font-bold text-indigo-700">
                      {Number(r.transferSuggestedQty).toLocaleString("ko-KR")} {r.unit}
                    </td>
                    <td className="px-3 py-2 font-mono">{r.needDate ?? "-"}</td>
                    <td className="px-3 py-2">
                      {r.alreadyCreated ? (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">지시 생성됨</span>
                      ) : (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">대기</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Manual transfer form */}
        <form onSubmit={handleManualCreate} className="mt-3 grid grid-cols-1 gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-4">
          <select
            value={manualMfrId}
            onChange={(e) => setManualMfrId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            required
          >
            {mfrs.map((m) => (
              <option key={m.id} value={m.id}>
                입고처: {m.name} ({m.ecountWarehouseCode})
              </option>
            ))}
          </select>
          <input
            type="text"
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
            placeholder="품목코드 (예: WT0001)"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
            required
          />
          <input
            type="number"
            min={1}
            value={manualQty}
            onChange={(e) => setManualQty(e.target.value)}
            placeholder="이동 수량"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            required
          />
          <button
            type="submit"
            disabled={loading}
            className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-900 disabled:opacity-50"
          >
            수동 창고이동 추가
          </button>
        </form>
      </div>

      {/* Transfer history */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-100 px-4 py-2.5 text-xs font-bold text-slate-700">
          창고이동 지시 이력 ({transfers.length}건)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="px-3 py-2">이동번호</th>
                <th className="px-3 py-2">일자</th>
                <th className="px-3 py-2">출하 → 입고 창고</th>
                <th className="px-3 py-2">품목</th>
                <th className="px-3 py-2 text-right">수량</th>
                <th className="px-3 py-2">상태</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {transfers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-400">
                    등록된 창고이동 이력이 없습니다.
                  </td>
                </tr>
              ) : (
                transfers.map((t) => (
                  <tr key={t.id}>
                    <td className="px-3 py-2 font-mono font-semibold">{t.transferNo}</td>
                    <td className="px-3 py-2 font-mono">{t.transferDate}</td>
                    <td className="px-3 py-2 font-mono">
                      {t.fromWarehouseCode} → {t.toWarehouseCode} ({t.manufacturerName})
                    </td>
                    <td className="px-3 py-2">
                      {t.materialItemName ?? t.materialItemCode} <span className="font-mono text-[10px] text-slate-400">({t.materialItemCode})</span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-semibold">
                      {Number(t.qty).toLocaleString("ko-KR")} {t.unit}
                    </td>
                    <td className="px-3 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${t.status === "EXPORTED" ? "bg-emerald-100 text-emerald-800" : "bg-sky-100 text-sky-800"}`}>
                        {t.status === "EXPORTED" ? "엑셀 내보냄" : "지시됨"}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 2. 물류관리 > 출하보고 변환 (제조소 출하보고 → ECOUNT 판매출고 엑셀)
 * ==========================================================================*/
interface ShipmentBatchView {
  id: string;
  fileName: string;
  manufacturerCode: string;
  batchKind?: string;
  parentBatchId?: string | null;
  uploadedBy: string;
  uploadedAt: string;
  totalLines: number;
  unmappedCount: number;
  blockedCount?: number;
  passCount?: number;
  exportCount?: number;
  totalQty: number;
  lines: {
    id: string;
    lineNo: number;
    shipDate: string;
    customerName: string;
    linkedOrderNo: string | null;
    rawItemCode: string | null;
    rawItemName: string;
    ecountItemCode: string | null;
    matched: boolean;
    qty: string;
    unit: string;
    lotNo: string | null;
    lotId?: string | null;
    releaseStatus?: string;
    openIncidentCode?: string | null;
    orderedQty: number | null;
    cumulativeShippedQty: number | null;
    defaultUnitPrice?: number | null;
  }[];
}

export function ShipmentReportPanel() {
  useEnsureM7Session();
  const [batches, setBatches] = useState<ShipmentBatchView[]>([]);
  const [mfrs, setMfrs] = useState<{ code: string; name: string; ecountWarehouseCode: string }[]>([]);
  const [mfrCode, setMfrCode] = useState("NEWNNEW");
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [diffOnlyByBatch, setDiffOnlyByBatch] = useState<Record<string, boolean>>({});
  const [priceInputs, setPriceInputs] = useState<Record<string, string>>({});
  const [summaryRefreshKey, setSummaryRefreshKey] = useState(0);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (Object.keys(priceInputs).length === 0) return;
    try {
      window.sessionStorage.setItem(
        "wettrust_shipment_unit_prices_v1",
        JSON.stringify(priceInputs)
      );
    } catch {
      // ignore storage quota errors
    }
  }, [priceInputs]);

  const load = useCallback(async () => {
    const res = await fetch("/api/m7/shipments", { cache: "no-store" });
    if (!res.ok) return;
    const j = await res.json();
    const nextBatches: ShipmentBatchView[] = j.batches ?? [];
    setBatches(nextBatches);
    setMfrs(j.manufacturers ?? []);
    if (j.manufacturers?.length) setMfrCode((p) => p || j.manufacturers[0].code);
    let stored: Record<string, string> = {};
    if (typeof window !== "undefined") {
      try {
        const raw = window.sessionStorage.getItem("wettrust_shipment_unit_prices_v1");
        if (raw) stored = JSON.parse(raw) as Record<string, string>;
      } catch {
        stored = {};
      }
    }
    setPriceInputs((prev) => {
      const next = { ...stored, ...prev };
      for (const b of nextBatches) {
        for (const l of b.lines) {
          if (!l.ecountItemCode) continue;
          const key = `${b.id}:${l.ecountItemCode}`;
          if (!(key in next) || next[key] === "") {
            next[key] =
              l.defaultUnitPrice != null && l.defaultUnitPrice > 0
                ? String(Math.round(l.defaultUnitPrice))
                : next[key] ?? "";
          }
        }
      }
      return next;
    });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleUpload = async (file: File | undefined) => {
    if (!file) return;
    setLoading(true);
    setNotice(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("manufacturerCode", mfrCode);
      const res = await fetch("/api/m7/shipments", { method: "POST", body: fd });
      const j = await res.json();
      if (!res.ok) throw new Error(j.message || "출하보고 업로드 실패");
      setNotice({
        type: j.batch?.unmappedCount > 0 || (Array.isArray(j.warnings) && j.warnings.length > 0) ? "err" : "ok",
        text: j.duplicate
          ? `동일한 출하보고 파일이 이미 등록되어 있습니다 (${file.name}) — 중복 전표 0건.`
          : `출하보고 ${j.batch.lines.length}행 등록 완료${j.batch.unmappedCount > 0 ? ` (미매핑 품목 ${j.batch.unmappedCount}건 — 매핑 전 엑셀 변환 차단)` : ""}${Array.isArray(j.warnings) && j.warnings.length > 0 ? ` · [경고] ${j.warnings.join(" / ")}` : ""}.`,
      });
      await load();
      setSummaryRefreshKey((n) => n + 1);
    } catch (e) {
      setNotice({ type: "err", text: e instanceof Error ? e.message : "업로드 오류" });
    } finally {
      setLoading(false);
    }
  };

  const resolveUnitPrice = (batchId: string, itemCode: string | null, defaultPrice?: number | null): number | null => {
    if (!itemCode) return null;
    const key = `${batchId}:${itemCode}`;
    const raw = key in priceInputs
      ? priceInputs[key]
      : defaultPrice != null && defaultPrice > 0
        ? String(Math.round(defaultPrice))
        : "";
    const trimmed = raw.trim().replace(/,/g, "");
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  };

  const handleSplitBatch = async (batchId: string) => {
    setNotice(null);
    const res = await fetch(`/api/m7/shipments/${batchId}/split`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const j = await res.json();
    if (!res.ok) {
      setNotice({ type: "err", text: j.message || "차단 행 분리 실패" });
      return;
    }
    setNotice({
      type: "ok",
      text: `차단 행 ${j.movedLineCount}건을 보류 배치로 분리했습니다. 남은 PASS ${j.remainingPassCount}건으로 ECOUNT 판매출고 엑셀을 생성할 수 있습니다.`,
    });
    await load();
    setSummaryRefreshKey((n) => n + 1);
  };

  const handleExport = async (batch: ShipmentBatchView) => {
    setNotice(null);
    const unitPrices: Record<string, number | null> = {};
    for (const l of batch.lines) {
      if (!l.ecountItemCode) continue;
      unitPrices[l.ecountItemCode] = resolveUnitPrice(batch.id, l.ecountItemCode, l.defaultUnitPrice);
    }
    const res = await fetch(`/api/m7/shipments/${batch.id}/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unitPrices }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      setNotice({ type: "err", text: j.message || "판매출고 엑셀 변환 실패" });
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ECOUNT_판매출고_${batch.id.slice(0, 8)}.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
    const missingCount = batch.lines.filter(
      (l) => l.matched && resolveUnitPrice(batch.id, l.ecountItemCode, l.defaultUnitPrice) === null
    ).length;
    setNotice({
      type: missingCount > 0 ? "err" : "ok",
      text:
        missingCount > 0
          ? `ECOUNT 판매출고 엑셀(.xlsx) 다운로드 완료 — 단가 미입력 ${missingCount}건은 단가·금액 칸이 빈칸으로 출력되었습니다.`
          : "ECOUNT 판매출고 엑셀(.xlsx) 다운로드 완료.",
    });
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Truck className="h-4 w-4 text-violet-600" />
              제조소 출하보고 → ECOUNT 판매출고 엑셀 변환
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              뉴앤뉴·다이아제약 직출하 보고서(.xlsx)를 업로드하면 중복 전표 차단·미매핑 예외·분할 출하 누적을 검증하고 ECOUNT 판매출고 엑셀을 생성합니다.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={mfrCode}
              onChange={(e) => setMfrCode(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
            >
              {mfrs.map((m) => (
                <option key={m.code} value={m.code}>
                  {m.name} ({m.code} · {m.ecountWarehouseCode})
                </option>
              ))}
            </select>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-700">
              <Upload className="h-3.5 w-3.5" />
              출하보고 엑셀 업로드 (.xlsx)
              <input
                type="file"
                accept=".xlsx,.xls"
                className="hidden"
                disabled={loading}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.currentTarget.value = "";
                  void handleUpload(f);
                }}
              />
            </label>
          </div>
        </div>

        {notice && (
          <div
            className={`mt-3 rounded-lg border px-3 py-2 text-xs font-medium ${
              notice.type === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-rose-200 bg-rose-50 text-rose-900"
            }`}
          >
            {notice.text}
          </div>
        )}
      </div>

      {batches.map((b) => {
        const missingPriceCount = b.lines.filter(
          (l) => l.matched && resolveUnitPrice(b.id, l.ecountItemCode, l.defaultUnitPrice) === null
        ).length;
        return (
        <div key={b.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
            <div className="text-xs">
              <span className="font-bold text-slate-900">{b.fileName}</span>
              <span className="ml-2 text-slate-500">
                {b.manufacturerCode} · {b.totalLines}행 · 합계 {b.totalQty.toLocaleString("ko-KR")}
              </span>
              {b.batchKind === "HOLD_SPLIT" && (
                <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                  보류 분리 배치
                </span>
              )}
              {b.unmappedCount > 0 && (
                <span className="ml-2 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                  미매핑 {b.unmappedCount}건
                </span>
              )}
              {(b.blockedCount ?? 0) > 0 && (
                <span className="ml-2 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                  출하판정 차단 {b.blockedCount}건
                </span>
              )}
              {(b.exportCount ?? 0) > 0 && (
                <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                  엑셀 생성 {b.exportCount}회 (ECOUNT 반영 별도)
                </span>
              )}
              {missingPriceCount > 0 && (
                <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                  단가 미입력 {missingPriceCount}건
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {(b.blockedCount ?? 0) > 0 && (b.passCount ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => void handleSplitBatch(b.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                >
                  <Scissors className="h-3.5 w-3.5" />
                  차단 행 보류 분리 (PASS {b.passCount}건 유지)
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleExport(b)}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
              >
                <Download className="h-3.5 w-3.5" />
                ECOUNT 판매출고 (.xlsx)
              </button>
            </div>
          </div>
          {missingPriceCount > 0 && (
            <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-[11px] font-medium text-amber-900">
              단가 미입력 {missingPriceCount}건 — 아래 품목별 판매단가를 입력하면 공급가액·부가세·금액합계가 자동 계산됩니다. 비워두면 0 대신 빈칸으로 출력됩니다.
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                <tr>
                  <th className="px-3 py-2">출하일</th>
                  <th className="px-3 py-2">거래처</th>
                  <th className="px-3 py-2">발주 연결</th>
                  <th className="px-3 py-2">품목 (ECOUNT 매핑)</th>
                  <th className="px-3 py-2 text-right">출하수량 (누적/발주)</th>
                  <th className="px-3 py-2 text-right">판매단가 (원)</th>
                  <th className="px-3 py-2">LOT / 출하판정</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {b.lines.map((l) => {
                  const unitPrice = resolveUnitPrice(b.id, l.ecountItemCode, l.defaultUnitPrice);
                  const supplyPreview = unitPrice !== null ? Math.round(Number(l.qty) * unitPrice) : null;
                  const priceKey = l.ecountItemCode ? `${b.id}:${l.ecountItemCode}` : "";
                  return (
                  <tr key={l.id} className={!l.matched ? "bg-rose-50/50" : undefined}>
                    <td className="px-3 py-2 font-mono">{l.shipDate}</td>
                    <td className="px-3 py-2">{l.customerName}</td>
                    <td className="px-3 py-2 font-mono text-indigo-700">{l.linkedOrderNo ?? "-"}</td>
                    <td className="px-3 py-2">
                      <div className="font-semibold">{l.rawItemName}</div>
                      <div className={`font-mono text-[10px] ${l.matched ? "text-emerald-700" : "text-rose-600"}`}>
                        {l.matched ? l.ecountItemCode : `미매핑 (${l.rawItemCode ?? "코드 없음"})`}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      <strong>{Number(l.qty).toLocaleString("ko-KR")}</strong> {l.unit}
                      {l.orderedQty !== null && (
                        <div className="text-[10px] text-slate-500">
                          누적 {(l.cumulativeShippedQty ?? 0).toLocaleString("ko-KR")} / {l.orderedQty.toLocaleString("ko-KR")}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {l.ecountItemCode ? (
                        <div className="inline-flex flex-col items-end">
                          <input
                            type="number"
                            min={0}
                            step={1}
                            placeholder="미입력"
                            aria-label={`${l.ecountItemCode} 판매단가`}
                            value={priceInputs[priceKey] ?? ""}
                            onChange={(e) =>
                              setPriceInputs((prev) => ({
                                ...prev,
                                [priceKey]: e.target.value,
                              }))
                            }
                            className={`w-24 rounded border px-2 py-1 text-right font-mono text-xs ${
                              unitPrice === null
                                ? "border-amber-300 bg-amber-50/60 text-amber-900"
                                : "border-slate-300 bg-white text-slate-900"
                            }`}
                          />
                          <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                            {supplyPreview !== null
                              ? `공급가 ${supplyPreview.toLocaleString("ko-KR")}원`
                              : "빈칸 출력"}
                          </div>
                        </div>
                      ) : (
                        <span className="text-[10px] text-slate-400">-</span>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-600">
                      <div>{l.lotNo ?? "-"}</div>
                      <span
                        className={`inline-block rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                          l.releaseStatus === "PASS"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-rose-100 text-rose-800"
                        }`}
                      >
                        {l.releaseStatus === "PASS"
                          ? "PASS"
                          : l.releaseStatus === "HOLD"
                            ? "HOLD 차단"
                            : l.releaseStatus === "FAIL"
                              ? "FAIL 차단"
                              : l.releaseStatus === "OPEN_INCIDENT"
                                ? `미해소 사건(${l.openIncidentCode ?? ""})`
                                : l.releaseStatus === "LOT_UNLINKED"
                                  ? "LOT 미연결"
                                  : "미판정 차단"}
                      </span>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        );
      })}
      <SalesReconAndSummaryPanel refreshKey={summaryRefreshKey} />
    </div>
  );
}

/* ============================================================================
 * 3. 물류관리 > 월말 재고대조 (ECOUNT vs 제조소 월말 재고표)
 * ==========================================================================*/
interface ReconBatchView {
  id: string;
  yearMonth: string;
  manufacturerCode: string;
  warehouseCode: string;
  fileName: string;
  unitMode?: "PCS" | "EA" | string;
  sourceColumns?: string | null;
  lotCount?: number;
  uploadedAt: string;
  matchCount: number;
  diffCount: number;
  lines: {
    id: string;
    itemCode: string;
    itemName: string;
    spec?: string | null;
    pcsPerPack?: number;
    erpEaQty?: string | null;
    warehouseQty?: string | null;
    packagingQty?: string | null;
    ecountQty: string;
    mfrQty: string;
    diffQty: string;
    status: string;
    causeEstimate?: string | null;
  }[];
}

export function MonthlyStockReconPanel({ onUploaded }: { onUploaded?: () => void } = {}) {
  useEnsureM7Session();
  const [batches, setBatches] = useState<ReconBatchView[]>([]);
  const [mfrs, setMfrs] = useState<{ code: string; name: string; ecountWarehouseCode: string }[]>([]);
  // 제조소별로 월말 대조에 쓸 ECOUNT 재고가 있는 달(최근 달부터)
  const [stockMonths, setStockMonths] = useState<Record<string, { yearMonth: string; asOf: string; rowCount: number }[]>>({});
  const [stockConfirm, setStockConfirm] = useState<{ file: File; message: string } | null>(null);
  const [mfrCode, setMfrCode] = useState("NEWNNEW");
  // 직접 고르기 전에는 이 제조소의 재고가 있는 가장 최근 달을 씁니다.
  const [pickedMonth, setPickedMonth] = useState("");
  const yearMonth = pickedMonth || stockMonths[mfrCode]?.[0]?.yearMonth || kstMonth(new Date());
  const readyStock = stockMonths[mfrCode]?.find((m) => m.yearMonth === yearMonth);
  const mfrName = mfrs.find((m) => m.code === mfrCode)?.name ?? mfrCode;
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [diffOnlyByBatch, setDiffOnlyByBatch] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    const res = await fetch("/api/m7/stock/monthly-recon", { cache: "no-store" });
    if (!res.ok) return;
    const j = await res.json();
    setBatches(j.batches ?? []);
    setMfrs(j.manufacturers ?? []);
    setStockMonths(j.stockMonths ?? {});
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleUploadEcountStock = async (file: File | undefined, confirmed = false) => {
    if (!file) return;
    setLoading(true);
    setNotice(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      if (confirmed) fd.append("confirmNoMaterials", "true");
      setStockConfirm(null);
      const res = await fetch("/api/m7/stock/import", { method: "POST", body: fd });
      const j = await res.json();
      if (j.code === "NO_MATERIAL_STOCK") {
        setStockConfirm({ file, message: j.message });
        return;
      }
      if (!res.ok) throw new Error(j.message || "ECOUNT 재고현황 업로드 실패");
      const reflectedCount = Number(j.importedRows ?? j.rowCount ?? 0);
      const whSummary =
        Array.isArray(j.warehouses) && j.warehouses.length > 0
          ? ` (${j.warehouses.join(", ")})`
          : "";
      setNotice({
        type: "ok",
        text: j.duplicate
          ? `동일한 ECOUNT 재고 파일이 이미 반영되어 있습니다 — 기준일 ${j.asOf ? kstDate(new Date(j.asOf)) : "-"} · ${reflectedCount}행${whSummary}. 이제 제조소 월말 재고표를 업로드하세요.`
          : `ECOUNT 창고별 재고현황 업로드 완료 — 기준일 ${j.asOf ? kstDate(new Date(j.asOf)) : "-"} · ${reflectedCount}행 반영${whSummary}. 이제 제조소 월말 재고표를 업로드하세요.`,
      });
      await load();
    } catch (e) {
      setNotice({ type: "err", text: e instanceof Error ? e.message : "ECOUNT 재고 업로드 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleUpload = async (file: File | undefined) => {
    if (!file) return;
    setLoading(true);
    setNotice(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("manufacturerCode", mfrCode);
      fd.append("yearMonth", yearMonth);
      const res = await fetch("/api/m7/stock/monthly-recon", { method: "POST", body: fd });
      const j = await res.json();
      if (!res.ok) throw new Error(j.message || "월말 재고표 대조 실패");
      setNotice({
        type: j.batch.diffCount > 0 ? "err" : "ok",
        text: j.duplicate
          ? `동일한 월말 재고표 파일이 이미 대조되어 있습니다 (${file.name}).`
          : `ECOUNT vs ${mfrCode} 월말 재고 대조 완료 — 일치 ${j.batch.matchCount}건 · 차이/미매핑 ${j.batch.diffCount}건`,
      });
      await load();
      onUploaded?.();
    } catch (e) {
      setNotice({ type: "err", text: e instanceof Error ? e.message : "대조 오류" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <FileSpreadsheet className="h-4 w-4 text-indigo-600" />
              ECOUNT vs 제조소 월말 재고표 대조
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              1단계로 ECOUNT 창고별 재고현황(.xlsx)을 올린 뒤, 2단계로 세종·뉴앤뉴·다이아제약 월말 재고표(.xlsx)를 업로드하면 자동 대조됩니다.
            </p>
            <div className="mt-1.5 text-[11px]">
              {readyStock ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-800">
                  {mfrName} {yearMonth} ECOUNT 재고 준비됨: 기준일 {readyStock.asOf} ({readyStock.rowCount}행)
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                  {mfrName} {yearMonth} ECOUNT 재고 없음 — 이 달 날짜의 재고를 &quot;1. ECOUNT 재고현황 업로드&quot;로 먼저 올리세요
                </span>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-800 hover:bg-indigo-100">
              <Upload className="h-3.5 w-3.5" />
              1. ECOUNT 재고현황 업로드 (.xlsx)
              <input
                type="file"
                accept=".xlsx,.xls"
                className="hidden"
                disabled={loading}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.currentTarget.value = "";
                  void handleUploadEcountStock(f);
                }}
              />
            </label>
            <input
              type="month"
              value={yearMonth}
              onChange={(e) => setPickedMonth(e.target.value)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
            />
            <select
              value={mfrCode}
              onChange={(e) => setMfrCode(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
            >
              {mfrs.map((m) => (
                <option key={m.code} value={m.code}>
                  {m.name} ({m.code} · {m.ecountWarehouseCode})
                </option>
              ))}
            </select>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
              <Upload className="h-3.5 w-3.5" />
              2. 제조소 월말 재고표 업로드 (.xlsx)
              <input
                type="file"
                accept=".xlsx,.xls"
                className="hidden"
                disabled={loading}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.currentTarget.value = "";
                  void handleUpload(f);
                }}
              />
            </label>
          </div>
        </div>
        {stockConfirm && (
          <div className="mt-3">
            <NoMaterialStockConfirm
              fileName={stockConfirm.file.name}
              message={stockConfirm.message}
              disabled={loading}
              onCancel={() => setStockConfirm(null)}
              onConfirm={() => void handleUploadEcountStock(stockConfirm.file, true)}
            />
          </div>
        )}

        {notice && (
          <div
            className={`mt-3 rounded-lg border px-3 py-2 text-xs font-medium ${
              notice.type === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-rose-200 bg-rose-50 text-rose-900"
            }`}
          >
            {notice.text}
          </div>
        )}
      </div>

      {batches.map((b) => {
        const isPcs = b.unitMode === "PCS";
        const diffOnly = Boolean(diffOnlyByBatch[b.id]);
        const visibleLines = diffOnly ? b.lines.filter((l) => l.status !== "MATCH") : b.lines;
        return (
          <div key={b.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-800">
                  <span>
                    {b.yearMonth} · {b.manufacturerCode} ({b.warehouseCode}) · {b.fileName}
                  </span>
                  <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                    {isPcs ? "일자별 수불부 (PCS 환산)" : "단순 재고표 (EA)"}
                  </span>
                  <span className="text-[11px] font-semibold text-emerald-700">일치 {b.matchCount}건</span>
                  <span className="text-[11px] font-semibold text-rose-700">차이 {b.diffCount}건</span>
                  {(b.lotCount ?? 0) > 0 && (
                    <span className="text-[11px] font-medium text-slate-500">LOT {b.lotCount}행</span>
                  )}
                </div>
                {b.sourceColumns && (
                  <div className="text-[11px] text-slate-500">사용 열: {b.sourceColumns}</div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {b.diffCount > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setDiffOnlyByBatch((prev) => ({ ...prev, [b.id]: !prev[b.id] }))
                    }
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                      diffOnly
                        ? "border-amber-300 bg-amber-50 text-amber-900"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {diffOnly ? `전체 보기 (${b.lines.length}건)` : `차이만 보기 (${b.diffCount}건)`}
                  </button>
                )}
                <a
                  href={`/api/m7/stock/monthly-recon/${b.id}/export`}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  <Download className="h-3.5 w-3.5" />
                  감리 보고서 다운로드 (.xlsx)
                </a>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2">품목코드</th>
                    <th className="px-3 py-2">품명</th>
                    {isPcs && <th className="px-3 py-2">규격</th>}
                    {isPcs && <th className="px-3 py-2 text-right">PCS/팩</th>}
                    {isPcs && <th className="px-3 py-2 text-right">ERP(EA)</th>}
                    <th className="px-3 py-2 text-right">{isPcs ? "ERP(PCS)" : "ECOUNT 재고"}</th>
                    {isPcs && <th className="px-3 py-2 text-right">창고(PCS)</th>}
                    {isPcs && <th className="px-3 py-2 text-right">포장실(PCS)</th>}
                    <th className="px-3 py-2 text-right">{isPcs ? "합계(PCS)" : "제조소 월말재고"}</th>
                    <th className="px-3 py-2 text-right">{isPcs ? "차이(PCS)" : "차이 (제조소−ECOUNT)"}</th>
                    <th className="px-3 py-2">판정</th>
                    {isPcs && <th className="px-3 py-2">원인 추정</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleLines.map((l) => (
                    <tr key={l.id} className={l.status !== "MATCH" ? "bg-amber-50/40" : undefined}>
                      <td className="px-3 py-2 font-mono font-semibold">{l.itemCode}</td>
                      <td className="px-3 py-2">{l.itemName}</td>
                      {isPcs && <td className="px-3 py-2 text-slate-600">{l.spec || "-"}</td>}
                      {isPcs && (
                        <td className="px-3 py-2 text-right font-mono text-slate-600">
                          {l.pcsPerPack ?? 1}
                        </td>
                      )}
                      {isPcs && (
                        <td className="px-3 py-2 text-right font-mono text-slate-600">
                          {Number(l.erpEaQty ?? 0).toLocaleString("ko-KR")}
                        </td>
                      )}
                      <td className="px-3 py-2 text-right font-mono">
                        {Number(l.ecountQty).toLocaleString("ko-KR")}
                      </td>
                      {isPcs && (
                        <td className="px-3 py-2 text-right font-mono text-slate-700">
                          {Number(l.warehouseQty ?? 0).toLocaleString("ko-KR")}
                        </td>
                      )}
                      {isPcs && (
                        <td className="px-3 py-2 text-right font-mono text-slate-700">
                          {Number(l.packagingQty ?? 0).toLocaleString("ko-KR")}
                        </td>
                      )}
                      <td className="px-3 py-2 text-right font-mono">
                        {Number(l.mfrQty).toLocaleString("ko-KR")}
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-mono font-bold ${
                          Number(l.diffQty) === 0 ? "text-emerald-700" : "text-rose-700"
                        }`}
                      >
                        {Number(l.diffQty) > 0
                          ? `+${Number(l.diffQty).toLocaleString("ko-KR")}`
                          : Number(l.diffQty).toLocaleString("ko-KR")}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            l.status === "MATCH"
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-rose-100 text-rose-800"
                          }`}
                        >
                          {l.status === "MATCH"
                            ? "일치"
                            : l.status === "SHORTAGE"
                              ? "부족"
                              : l.status === "SURPLUS"
                                ? "과다"
                                : "미매핑"}
                        </span>
                      </td>
                      {isPcs && (
                        <td className="px-3 py-2 text-[11px] text-slate-600">
                          {l.causeEstimate || ""}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ============================================================================
 * 4. 품질관리 > 입고·검사 수신기록 (제조소 입고확인서·검사결과 수신)
 * ==========================================================================*/
interface QaRecordView {
  id: string;
  recordType: "RECEIPT_CONFIRMATION" | "INSPECTION_RESULT";
  manufacturerCode: string;
  productionOrderNo: string | null;
  itemCode: string;
  itemName: string;
  lotNo: string | null;
  qty: string | null;
  unit: string | null;
  inspectedOn: string;
  result: "PENDING" | "PASS" | "HOLD" | "FAIL";
  documentName: string | null;
  note: string | null;
  recordedBy: string;
}

interface QaPreset {
  id: string;
  label: string;
  manufacturerCode: string;
  productionOrderNo: string;
  itemCode: string;
  itemName: string;
  qty: number;
  lotNo: string;
}

export function QualityRecordsPanel() {
  useEnsureM7Session();
  const [records, setRecords] = useState<QaRecordView[]>([]);
  const [mfrs, setMfrs] = useState<{ code: string; name: string; ecountWarehouseCode: string }[]>([]);
  const [presets, setPresets] = useState<QaPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState("");
  const [recordType, setRecordType] = useState<"RECEIPT_CONFIRMATION" | "INSPECTION_RESULT">("INSPECTION_RESULT");
  const [mfrCode, setMfrCode] = useState("NEWNNEW");
  const [orderNo, setOrderNo] = useState("");
  const [itemCode, setItemCode] = useState("");
  const [itemName, setItemName] = useState("");
  const [lotNo, setLotNo] = useState("");
  const [qty, setQty] = useState("");
  const [docName, setDocName] = useState("");
  const [result, setResult] = useState<"PENDING" | "PASS" | "HOLD" | "FAIL">("PASS");
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/m7/quality-records", { cache: "no-store" });
    if (!res.ok) return;
    const j = await res.json();
    setRecords(j.records ?? []);
    setMfrs(j.manufacturers ?? []);
    setPresets(j.presets ?? []);
  }, []);

  const applyPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    const p = presets.find((x) => x.id === presetId);
    if (!p) return;
    setRecordType("INSPECTION_RESULT");
    setMfrCode(p.manufacturerCode);
    setOrderNo(p.productionOrderNo);
    setItemCode(p.itemCode);
    setItemName(p.itemName);
    setQty(String(p.qty));
    if (p.lotNo) setLotNo(p.lotNo);
    setResult("PASS");
  };

  useEffect(() => {
    void load();
  }, [load]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    const res = await fetch("/api/m7/quality-records", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recordType,
        manufacturerCode: mfrCode,
        productionOrderNo: orderNo || null,
        itemCode,
        itemName: itemName || itemCode,
        lotNo: lotNo || null,
        qty: qty ? Number(qty) : null,
        result,
        documentName: docName || null,
      }),
    });
    const j = await res.json();
    if (!res.ok) {
      setNotice({ type: "err", text: j.message || "기록 등록 실패" });
      return;
    }
    setItemCode("");
    setItemName("");
    setLotNo("");
    setQty("");
    setDocName("");
    setNotice({ type: "ok", text: "제조소 입고확인서·검사결과 수신 기록이 저장되었습니다." });
    await load();
  };

  return (
    <div className="space-y-4">
      <MarketReleaseWorkbench />
      <RecallWorkbench />
      <form onSubmit={handleSubmit} className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <ClipboardCheck className="h-4 w-4 text-emerald-600" />
              제조소 입고확인서 · 검사결과 수신 기록
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              뉴앤뉴·다이아제약으로부터 수신한 부자재 입고확인서 및 완제품 성적서·검사결과를 기록합니다.
            </p>
          </div>
          <button type="button" onClick={() => void load()} className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>

        {notice && (
          <div className={`mt-3 rounded-lg border px-3 py-2 text-xs font-medium ${notice.type === "ok" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-rose-200 bg-rose-50 text-rose-900"}`}>
            {notice.text}
          </div>
        )}

        {presets.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2">
            <span className="text-xs font-semibold text-emerald-900">생산발주에서 자동 채움</span>
            <select
              value={selectedPresetId}
              onChange={(e) => applyPreset(e.target.value)}
              className="min-w-[260px] flex-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="">-- 확정/완료된 생산발주 선택 시 제조소·품목·수량 자동 입력 --</option>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-4">
          <select value={recordType} onChange={(e) => setRecordType(e.target.value as QaRecordView["recordType"])} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs">
            <option value="RECEIPT_CONFIRMATION">제조소 입고확인서</option>
            <option value="INSPECTION_RESULT">검사결과 / 성적서</option>
          </select>
          <select value={mfrCode} onChange={(e) => setMfrCode(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs">
            {mfrs.map((m) => (
              <option key={m.code} value={m.code}>{m.name} ({m.code} · {m.ecountWarehouseCode})</option>
            ))}
          </select>
          <input type="text" value={orderNo} onChange={(e) => setOrderNo(e.target.value)} placeholder="생산발주번호 (선택)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs" />
          <input type="text" value={itemCode} onChange={(e) => setItemCode(e.target.value)} placeholder="품목코드 *" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs" required />
          <input type="text" value={itemName} onChange={(e) => setItemName(e.target.value)} placeholder="품명" className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs" />
          <input type="text" value={lotNo} onChange={(e) => setLotNo(e.target.value)} placeholder="LOT 번호" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs" />
          <input type="number" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="수량 (EA)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs" />
          <div className="flex gap-1.5">
            <select value={result} onChange={(e) => setResult(e.target.value as QaRecordView["result"])} className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs">
              <option value="PASS">합격 (PASS)</option>
              <option value="PENDING">대기 (PENDING)</option>
              <option value="HOLD">보류 (HOLD)</option>
              <option value="FAIL">불합격 (FAIL)</option>
            </select>
            <button type="submit" className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
              기록
            </button>
          </div>
          <div className="flex gap-2 sm:col-span-4">
            <input type="text" value={docName} onChange={(e) => setDocName(e.target.value)} placeholder="수신 문서명 / 근거 파일명 (파일 선택 시 자동 입력)" className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs" />
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100">
              <Upload className="h-3.5 w-3.5" />
              파일명 불러오기
              <input
                type="file"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) setDocName(f.name);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
        </div>
      </form>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-100 px-4 py-2.5 text-xs font-bold text-slate-700">
          수신 기록 목록 ({records.length}건)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="px-3 py-2">일자</th>
                <th className="px-3 py-2">구분</th>
                <th className="px-3 py-2">제조소</th>
                <th className="px-3 py-2">품목 / 발주번호</th>
                <th className="px-3 py-2">LOT / 수량</th>
                <th className="px-3 py-2">수신 문서</th>
                <th className="px-3 py-2">판정</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {records.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                    등록된 입고확인서·검사결과 수신 기록이 없습니다.
                  </td>
                </tr>
              ) : (
                records.map((r) => (
                  <tr key={r.id}>
                    <td className="px-3 py-2 font-mono">{r.inspectedOn}</td>
                    <td className="px-3 py-2">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                        {r.recordType === "RECEIPT_CONFIRMATION" ? "입고확인서" : "검사결과"}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-semibold">{r.manufacturerCode}</td>
                    <td className="px-3 py-2">
                      <div className="font-semibold">{r.itemName}</div>
                      <div className="font-mono text-[10px] text-slate-500">
                        {r.itemCode} {r.productionOrderNo ? `· ${r.productionOrderNo}` : ""}
                      </div>
                    </td>
                    <td className="px-3 py-2 font-mono">
                      {r.lotNo ?? "-"} {r.qty ? `/ ${Number(r.qty).toLocaleString("ko-KR")} ${r.unit ?? "EA"}` : ""}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-slate-600">{r.documentName ?? "-"}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          r.result === "PASS"
                            ? "bg-emerald-100 text-emerald-800"
                            : r.result === "FAIL"
                              ? "bg-rose-100 text-rose-800"
                              : r.result === "HOLD"
                                ? "bg-amber-100 text-amber-800"
                                : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {r.result === "PASS"
                          ? "합격 (제조소)"
                          : r.result === "FAIL"
                            ? "불합격"
                            : r.result === "HOLD"
                              ? "보류"
                              : "대기"}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
