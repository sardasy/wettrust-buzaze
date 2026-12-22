"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertOctagon, Clock, PhoneCall, RefreshCw, ShieldAlert } from "lucide-react";

interface LotOption {
  id: string;
  manufacturerCode: string;
  itemCode: string;
  normalizedLotNo: string;
}

interface RecallTarget {
  id: string;
  customerCode: string | null;
  customerName: string;
  shipmentLineCount: number;
  shippedQty: number;
  confirmed: boolean;
  contactable: boolean;
  contactSource: string;
  contactSummary: string | null;
}

interface RecallRunView {
  id: string;
  recallNo: string;
  recallType: "MOCK" | "ACTUAL";
  lotId: string;
  manufacturerCode: string;
  itemCode: string;
  normalizedLotNo: string;
  asOfAt: string;
  startedAt: string;
  completedAt: string;
  elapsedMs: number;
  totalShippedQty: number;
  confirmedShippedQty: number;
  traceCompletenessPct: number;
  unconfirmedLineCount: number;
  totalCustomerCount: number;
  contactableCustomerCount: number;
  scopeLimitations: string[];
  reason: string;
  executedBy: string;
  targets: RecallTarget[];
}

export function RecallWorkbench() {
  const [lots, setLots] = useState<LotOption[]>([]);
  const [runs, setRuns] = useState<RecallRunView[]>([]);
  const [selectedLotId, setSelectedLotId] = useState("");
  const [recallType, setRecallType] = useState<"MOCK" | "ACTUAL">("MOCK");
  const [reason, setReason] = useState("");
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

  const handleRunRecall = async (e: React.FormEvent) => {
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
          reason: reason.trim() || undefined,
          startedAt,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.message || "회수 실행 실패");
      setReason("");
      setNotice({
        type: "ok",
        text: `${j.run.recallType === "ACTUAL" ? "실제회수" : "모의회수"}(${j.run.recallNo}) 불변 저장 완료 — 추적 완료율 ${j.run.traceCompletenessPct}% · 소요 ${j.run.elapsedMs}ms`,
      });
      await load();
    } catch (err) {
      setNotice({ type: "err", text: err instanceof Error ? err.message : "실행 오류" });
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

  return (
    <div className="rounded-xl border border-rose-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <AlertOctagon className="h-4 w-4 text-rose-600" />
            WP-09 모의회수 · 실제회수 실행 및 통합 품질사건
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            LOT 1개 기준으로 고객별 출하량·걸린 시간·추적 완료율·연락 가능 여부·범위 한계를 불변 기록으로 저장합니다.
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

      {/* 모의회수 / 실제회수 실행 폼 */}
      <form
        onSubmit={(e) => void handleRunRecall(e)}
        className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 md:grid-cols-5"
      >
        <select
          value={selectedLotId}
          onChange={(e) => setSelectedLotId(e.target.value)}
          className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono md:col-span-2"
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
        <select
          value={recallType}
          onChange={(e) => setRecallType(e.target.value as "MOCK" | "ACTUAL")}
          className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold"
        >
          <option value="MOCK">모의회수 (MOCK)</option>
          <option value="ACTUAL">실제회수 (ACTUAL)</option>
        </select>
        <input
          type="text"
          placeholder="실행 사유 (예: 반기 모의회수 훈련)"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        />
        <button
          type="submit"
          disabled={busy || !selectedLotId}
          className="rounded bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
        >
          회수 대상 산출 · 불변 저장
        </button>
      </form>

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
                  {r.manufacturerCode} / {r.itemCode} / {r.normalizedLotNo}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                <span className="inline-flex items-center gap-1 text-slate-700">
                  <Clock className="h-3 w-3" />
                  소요 {r.elapsedMs}ms
                </span>
                <span
                  className={`font-bold ${
                    r.traceCompletenessPct >= 100 ? "text-emerald-700" : "text-rose-700"
                  }`}
                >
                  추적 완료율 {r.traceCompletenessPct}%
                  {r.unconfirmedLineCount > 0 ? ` (미확정 ${r.unconfirmedLineCount}행)` : ""}
                </span>
                <span className="inline-flex items-center gap-1 text-indigo-700">
                  <PhoneCall className="h-3 w-3" />
                  연락가능 {r.contactableCustomerCount}/{r.totalCustomerCount}개사
                </span>
              </div>
            </div>

            {/* 범위 한계 표시 */}
            <div className="border-b border-amber-100 bg-amber-50/70 px-3 py-1.5 text-[11px] text-amber-950">
              <span className="font-bold">범위 한계:</span>{" "}
              {r.scopeLimitations.join(" · ")}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-white text-[11px] font-semibold text-slate-600">
                  <tr className="border-b border-slate-100">
                    <th className="px-3 py-1.5">거래처코드</th>
                    <th className="px-3 py-1.5">1차 거래처</th>
                    <th className="px-3 py-1.5 text-right">출하수량</th>
                    <th className="px-3 py-1.5">추적 확정</th>
                    <th className="px-3 py-1.5">연락 가능 여부 (ECOUNT 원본)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {r.targets.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-2 text-center text-slate-400">
                        기준 시점({r.asOfAt.slice(0, 16)})까지 해당 LOT 출하 내역 없음
                      </td>
                    </tr>
                  ) : (
                    r.targets.map((t) => (
                      <tr key={t.id}>
                        <td className="px-3 py-1.5 font-mono text-indigo-700">
                          {t.customerCode ?? "미확정"}
                        </td>
                        <td className="px-3 py-1.5 font-semibold">{t.customerName}</td>
                        <td className="px-3 py-1.5 text-right font-mono font-bold">
                          {t.shippedQty.toLocaleString("ko-KR")} EA ({t.shipmentLineCount}행)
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
          </div>
        ))}
      </div>
    </div>
  );
}
