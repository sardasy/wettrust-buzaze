"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertOctagon,
  Clock,
  Eye,
  PhoneCall,
  RefreshCw,
  Save,
  ShieldAlert,
} from "lucide-react";
import { Wp09Phase2Workbench } from "./Wp09Phase2Workbench";
import { kstDate } from "@/modules/m7/shared/time";

interface LotOption {
  id: string;
  manufacturerCode: string;
  itemCode: string;
  normalizedLotNo: string;
}

interface RecallSourceLine {
  shipmentLineId: string;
  batchId: string;
  shipDate: string;
  qty: number;
  unit: string;
  customerCode: string | null;
  customerName: string;
  lotId: string | null;
  lotNo: string | null;
  releaseDecisionId: string | null;
  releaseDecisionStatus: string | null;
  releaseDecisionSource?: "EXPORT_AT_SHIPMENT" | "CURRENT_LOT_DECISION" | "NONE";
  releaseDecisionDecidedAt?: string | null;
  exportedAt?: string | null;
  confirmed: boolean;
  unconfirmedReason: string | null;
}

interface RecallUnitSummary {
  unit: string;
  totalShippedQty: number;
  confirmedShippedQty: number;
  traceCompletenessPct: number;
  unconfirmedLineCount: number;
}

interface RecallTarget {
  id?: string;
  customerCode: string | null;
  customerName: string;
  unit: string;
  shipmentLineCount: number;
  shippedQty: number;
  confirmed: boolean;
  contactable: boolean;
  contactSource: string;
  contactSummary: string | null;
  sourceLines: RecallSourceLine[];
}

interface RecallPreviewView {
  idempotencyKey: string;
  previewHash: string;
  lotId: string;
  manufacturerCode: string;
  itemCode: string;
  normalizedLotNo: string;
  recallType: "MOCK" | "ACTUAL";
  asOfDate: string;
  startedAt: string;
  elapsedMs: number;
  reason: string;
  totalShippedQty: number;
  confirmedShippedQty: number;
  traceCompletenessPct: number | null;
  unitSummaries: RecallUnitSummary[];
  unconfirmedLineCount: number;
  totalCustomerCount: number;
  contactableCustomerCount: number;
  scopeLimitations: string[];
  targets: RecallTarget[];
}

interface RecallRunView {
  id: string;
  recallNo: string;
  recallType: "MOCK" | "ACTUAL";
  lotId: string;
  manufacturerCode: string;
  itemCode: string;
  normalizedLotNo: string;
  asOfDate: string;
  asOfAt: string;
  startedAt: string;
  completedAt: string;
  elapsedMs: number;
  totalShippedQty: number;
  confirmedShippedQty: number;
  traceCompletenessPct: number | null;
  unitSummaries: RecallUnitSummary[];
  unconfirmedLineCount: number;
  totalCustomerCount: number;
  contactableCustomerCount: number;
  scopeLimitations: string[];
  reason: string;
  executedBy: string;
  targets: RecallTarget[];
}

function formatCompleteness(pct: number | null): string {
  return pct === null ? "대상 없음" : `${pct}%`;
}

function formatUnitSummaries(units: RecallUnitSummary[]): string {
  if (!units || units.length === 0) return "출하 0건";
  return units
    .map(
      (u) =>
        `${u.totalShippedQty.toLocaleString("ko-KR")} ${u.unit} (완료율 ${u.traceCompletenessPct}%)`
    )
    .join(" · ");
}

function formatDecisionBadge(sl: RecallSourceLine): string {
  if (sl.releaseDecisionSource === "EXPORT_AT_SHIPMENT") {
    return `출고당시 ${sl.releaseDecisionStatus ?? ""}`;
  }
  if (sl.releaseDecisionSource === "CURRENT_LOT_DECISION") {
    return `현재LOT ${sl.releaseDecisionStatus ?? ""}(사후)`;
  }
  return "미판정";
}

export function RecallWorkbench() {
  const [lots, setLots] = useState<LotOption[]>([]);
  const [runs, setRuns] = useState<RecallRunView[]>([]);
  const [selectedLotId, setSelectedLotId] = useState("");
  const [recallType, setRecallType] = useState<"MOCK" | "ACTUAL">("MOCK");
  const [asOfDate, setAsOfDate] = useState("");
  useEffect(() => {
    setAsOfDate((v) => v || kstDate(new Date()));
  }, []);
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<RecallPreviewView | null>(null);
  const [incidentType, setIncidentType] = useState("QUALITY_DEFECT");
  const [incidentDesc, setIncidentDesc] = useState("");
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [lotsRes, runsRes] = await Promise.all([
      fetch("/api/m7/lots", { cache: "no-store" }),
      fetch("/api/m7/recalls", { cache: "no-store" }),
    ]);
    if (lotsRes.ok) {
      const j = await lotsRes.json();
      const nextLots: LotOption[] = j.lots ?? [];
      setLots(nextLots);
      if (nextLots.length > 0) {
        setSelectedLotId((prev) => prev || nextLots[0].id);
      }
    }
    if (runsRes.ok) {
      const j = await runsRes.json();
      setRuns(j.runs ?? []);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handlePreviewRecall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLotId) {
      setNotice({ type: "err", text: "회수 대상 LOT를 선택하세요." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const startedAt = new Date().toISOString();
      const res = await fetch("/api/m7/recalls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lotId: selectedLotId,
          recallType,
          asOfDate,
          reason: reason.trim() || undefined,
          startedAt,
          preview: true,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.message || "회수 대상 미리보기 실패");
      setPreview(j as RecallPreviewView);
    } catch (err) {
      setNotice({ type: "err", text: err instanceof Error ? err.message : "미리보기 오류" });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSave = async () => {
    if (!preview) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/m7/recalls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lotId: preview.lotId,
          recallType: preview.recallType,
          asOfDate: preview.asOfDate,
          reason: preview.reason,
          startedAt: preview.startedAt,
          idempotencyKey: preview.idempotencyKey,
          previewHash: preview.previewHash,
          preview: false,
        }),
      });
      const j = await res.json();
      if (res.status === 409 && j.code === "PREVIEW_STALE" && j.preview) {
        setPreview(j.preview as RecallPreviewView);
        setNotice({
          type: "err",
          text: j.message || "미리보기 이후 출하 데이터가 변경되었습니다. 갱신된 미리보기를 다시 확인하세요.",
        });
        return;
      }
      if (!res.ok) throw new Error(j.message || "회수 저장 실패");
      setPreview(null);
      setReason("");
      setNotice({
        type: "ok",
        text: j.duplicate
          ? `이미 저장된 회수 실행(${j.run.recallNo})입니다 (중복 저장 차단).`
          : `${j.run.recallType === "ACTUAL" ? "실제회수" : "모의회수"}(${j.run.recallNo}) 불변 저장 완료 — 기준일 ${j.run.asOfDate} · 추적 완료율 ${formatCompleteness(j.run.traceCompletenessPct)} · 소요 ${j.run.elapsedMs}ms`,
      });
      await load();
    } catch (err) {
      setNotice({ type: "err", text: err instanceof Error ? err.message : "저장 오류" });
    } finally {
      setBusy(false);
    }
  };

  const handleAddIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLotId || !incidentDesc.trim()) {
      setNotice({ type: "err", text: "LOT와 품질사건 내용을 입력하세요." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/m7/unreleased-incidents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lotId: selectedLotId,
          incidentType,
          description: incidentDesc.trim(),
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.message || "품질사건 등록 실패");
      setIncidentDesc("");
      setNotice({
        type: "ok",
        text: `통합 품질사건(${j.incident.incidentCode} · ${j.incident.incidentType}) 등록 완료`,
      });
    } catch (err) {
      setNotice({ type: "err", text: err instanceof Error ? err.message : "등록 오류" });
    } finally {
      setBusy(false);
    }
  };

  const renderTargetsTable = (targets: RecallTarget[], emptyText: string) => (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="bg-white text-[11px] font-semibold text-slate-600">
          <tr className="border-b border-slate-100">
            <th className="px-3 py-1.5">거래처코드</th>
            <th className="px-3 py-1.5">1차 거래처</th>
            <th className="px-3 py-1.5 text-right">출하수량 (단위별)</th>
            <th className="px-3 py-1.5">추적 확정</th>
            <th className="px-3 py-1.5">연락 가능 여부 (ECOUNT 원본)</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {targets.length === 0 ? (
            <tr>
              <td colSpan={5} className="px-3 py-2 text-center text-slate-400">
                {emptyText}
              </td>
            </tr>
          ) : (
            targets.map((t, idx) => (
              <tr key={t.id ?? idx}>
                <td className="px-3 py-1.5 font-mono text-indigo-700">
                  {t.customerCode ?? "미확정(개별행)"}
                </td>
                <td className="px-3 py-1.5">
                  <div className="font-semibold">{t.customerName}</div>
                  {t.sourceLines.length > 0 && (
                    <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                      근거{" "}
                      {t.sourceLines
                        .map(
                          (sl) =>
                            `${sl.shipDate} ${sl.qty.toLocaleString("ko-KR")}${sl.unit}(${formatDecisionBadge(sl)})`
                        )
                        .join(", ")}
                    </div>
                  )}
                </td>
                <td className="px-3 py-1.5 text-right font-mono font-bold">
                  {t.shippedQty.toLocaleString("ko-KR")} {t.unit} ({t.shipmentLineCount}행)
                </td>
                <td className="px-3 py-1.5">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      t.confirmed
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-rose-100 text-rose-800"
                    }`}
                  >
                    {t.confirmed ? "확정" : "확인 필요"}
                  </span>
                </td>
                <td className="px-3 py-1.5 text-[11px]">
                  <span
                    className={`mr-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      t.contactable
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-rose-100 text-rose-800"
                    }`}
                  >
                    {t.contactable ? "연락 가능" : "연락 불가"}
                  </span>
                  <span className="text-slate-600">{t.contactSummary}</span>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="rounded-xl border border-rose-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <AlertOctagon className="h-4 w-4 text-rose-600" />
            WP-09 모의회수 · 실제회수 실행 및 통합 품질사건
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            실제 출하일(기준일) 기준으로 회수 대상을 먼저 미리보기한 뒤 원출하 근거와 함께 불변 저장합니다.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          새로고침
        </button>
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

      {/* 1단계: 기준일 선택 + 회수 대상 미리보기 */}
      <form
        onSubmit={(e) => void handlePreviewRecall(e)}
        className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 md:grid-cols-6"
      >
        <select
          value={selectedLotId}
          onChange={(e) => {
            setSelectedLotId(e.target.value);
            setPreview(null);
          }}
          className="rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs md:col-span-2"
        >
          {lots.length === 0 ? (
            <option value="">등록된 LOT 없음</option>
          ) : (
            lots.map((l) => (
              <option key={l.id} value={l.id}>
                {l.manufacturerCode} · {l.itemCode} · {l.normalizedLotNo}
              </option>
            ))
          )}
        </select>
        <input
          type="date"
          value={asOfDate}
          onChange={(e) => {
            setAsOfDate(e.target.value);
            setPreview(null);
          }}
          aria-label="회수 기준일 (출하일 기준)"
          className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
        />
        <select
          value={recallType}
          onChange={(e) => {
            setRecallType(e.target.value as "MOCK" | "ACTUAL");
            setPreview(null);
          }}
          className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold"
        >
          <option value="MOCK">모의회수 (MOCK)</option>
          <option value="ACTUAL">실제회수 (ACTUAL)</option>
        </select>
        <input
          type="text"
          placeholder="실행 사유"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        />
        <button
          type="submit"
          disabled={busy || !selectedLotId}
          className="inline-flex items-center justify-center gap-1 rounded bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          <Eye className="h-3.5 w-3.5" />
          1. 대상 미리보기
        </button>
      </form>

      {/* 2단계: 미리보기 확인 후 불변 저장 확정 */}
      {preview && (
        <div className="mt-3 overflow-hidden rounded-lg border-2 border-indigo-300 bg-indigo-50/30">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-indigo-50 px-3 py-2 text-xs">
            <div>
              <span className="font-bold text-indigo-900">
                [저장 전 미리보기] 기준일 {preview.asOfDate} · {preview.normalizedLotNo}
              </span>
              <span className="ml-2 font-mono text-[11px] text-slate-700">
                {formatUnitSummaries(preview.unitSummaries)} · 연락가능{" "}
                {preview.contactableCustomerCount}/{preview.totalCustomerCount}개사
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
              >
                취소
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmSave()}
                className="inline-flex items-center gap-1 rounded bg-rose-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                2. 불변 저장 확정
              </button>
            </div>
          </div>
          <div className="border-b border-amber-100 bg-amber-50/70 px-3 py-1.5 text-[11px] text-amber-950">
            <span className="font-bold">범위 한계:</span> {preview.scopeLimitations.join(" · ")}
          </div>
          {renderTargetsTable(
            preview.targets,
            `기준일(${preview.asOfDate}) 이전 출하 내역이 없습니다.`
          )}
        </div>
      )}

      {/* 통합 품질사건 등록 폼 */}
      <form
        onSubmit={(e) => void handleAddIncident(e)}
        className="mt-2 grid grid-cols-1 gap-2 rounded-lg border border-amber-200 bg-amber-50/40 p-2.5 md:grid-cols-5"
      >
        <select
          value={incidentType}
          onChange={(e) => setIncidentType(e.target.value)}
          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-semibold"
        >
          <option value="QUALITY_DEFECT">품질 이상 (QUALITY_DEFECT)</option>
          <option value="CUSTOMER_COMPLAINT">고객 불만 (CUSTOMER_COMPLAINT)</option>
          <option value="HOLD_FOLLOWUP">HOLD 후속 조치</option>
          <option value="RECALL_TRIGGER">회수 유발 사건</option>
        </select>
        <input
          type="text"
          placeholder="선택 LOT에 기록할 품질사건 내용 *"
          value={incidentDesc}
          onChange={(e) => setIncidentDesc(e.target.value)}
          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs md:col-span-3"
        />
        <button
          type="submit"
          disabled={busy || !selectedLotId}
          className="inline-flex items-center justify-center gap-1 rounded bg-amber-600 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
        >
          <ShieldAlert className="h-3.5 w-3.5" />
          품질사건 기록
        </button>
      </form>

      {/* 저장된 불변 회수 실행 이력 */}
      <div className="mt-4 space-y-3">
        {runs.map((r) => (
          <div
            key={r.id}
            className="overflow-hidden rounded-lg border border-slate-200 bg-white"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-3 py-2 text-xs">
              <div>
                <span
                  className={`mr-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    r.recallType === "ACTUAL"
                      ? "bg-rose-100 text-rose-800"
                      : "bg-indigo-100 text-indigo-800"
                  }`}
                >
                  {r.recallType === "ACTUAL" ? "실제회수" : "모의회수"}
                </span>
                <span className="font-mono font-bold text-slate-900">{r.recallNo}</span> ·{" "}
                <span className="font-mono">
                  기준일 {r.asOfDate} · {r.manufacturerCode} / {r.itemCode} / {r.normalizedLotNo}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                <span className="inline-flex items-center gap-1 text-slate-700">
                  <Clock className="h-3 w-3" />
                  소요 {r.elapsedMs}ms
                </span>
                <span
                  className={`font-bold ${
                    r.traceCompletenessPct === 100
                      ? "text-emerald-700"
                      : r.traceCompletenessPct === null
                        ? "text-slate-500"
                        : "text-rose-700"
                  }`}
                >
                  {formatUnitSummaries(r.unitSummaries)}
                  {r.unconfirmedLineCount > 0 ? ` (미확정 ${r.unconfirmedLineCount}행)` : ""}
                </span>
                <span className="inline-flex items-center gap-1 text-indigo-700">
                  <PhoneCall className="h-3 w-3" />
                  연락가능 {r.contactableCustomerCount}/{r.totalCustomerCount}개사
                </span>
              </div>
            </div>

            <div className="border-b border-amber-100 bg-amber-50/70 px-3 py-1.5 text-[11px] text-amber-950">
              <span className="font-bold">범위 한계:</span>{" "}
              {r.scopeLimitations.join(" · ")}
            </div>

            {renderTargetsTable(
              r.targets,
              `기준일(${r.asOfDate}) 이전 해당 LOT 출하 내역 없음`
            )}
          </div>
        ))}
      </div>

      <Wp09Phase2Workbench />
    </div>
  );
}
