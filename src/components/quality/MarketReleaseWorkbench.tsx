"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCheck2,
  Search,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { kstDateTime } from "@/modules/m7/shared/time";

interface LotSummary {
  id: string;
  manufacturerCode: string;
  itemCode: string;
  rawLotNo: string;
  normalizedLotNo: string;
  totalCompletedQty: number;
  totalShippedQty: number;
  shippedExceedsCompleted: boolean;
  leadingZeroWarning: boolean;
  evidenceCount: number;
  latestDecision: {
    id: string;
    decision: "PASS" | "HOLD" | "FAIL";
    reason: string;
    decidedByName: string;
    decidedAt: string;
  } | null;
  openIncidentCount: number;
}

interface IncidentSummary {
  id: string;
  incidentCode: string;
  incidentType?: string;
  lotId: string | null;
  lotNoRaw: string | null;
  normalizedLotNo: string | null;
  manufacturerCode: string;
  itemCode: string;
  customerName: string | null;
  qty: number | null;
  shipDate: string | null;
  sameDayRelease?: boolean;
  latestDecision: string | null;
  status: string;
  resolutionNote: string | null;
}

interface TraceStage {
  stage: string;
  label: string;
  implemented: boolean;
  reason?: string;
  records: Record<string, unknown>[];
}

interface LotGap {
  code: string;
  severity: "ERROR" | "WARNING";
  message: string;
}

export function MarketReleaseWorkbench() {
  const [lots, setLots] = useState<LotSummary[]>([]);
  const [incidents, setIncidents] = useState<IncidentSummary[]>([]);
  const [selectedLotId, setSelectedLotId] = useState<string>("");
  const [traceStages, setTraceStages] = useState<TraceStage[]>([]);
  const [gaps, setGaps] = useState<LotGap[]>([]);
  const [traceKeyInput, setTraceKeyInput] = useState("");
  const [traceMatches, setTraceMatches] = useState<
    Array<{
      traceKey: string;
      productionOrderNo: string | null;
      lotNo: string;
      itemCode: string;
      customerName: string;
      shipDate: string;
      qty: number;
    }>
  >([]);

  // Decision form
  const [decision, setDecision] = useState<"PASS" | "HOLD" | "FAIL">("PASS");
  const [decidedByName, setDecidedByName] = useState("");
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const [affectedExports, setAffectedExports] = useState<
    Array<{ fileName: string; batchId: string; exportedAt: string; traceKey: string }>
  >([]);
  const [revocationInfo, setRevocationInfo] = useState<{
    affectedNotices: Array<{ noticeNo: string; fileName: string }>;
    revocationNotice: { noticeNo: string; fileName: string; downloadUrl: string } | null;
  } | null>(null);
  const [noticeMfr, setNoticeMfr] = useState("DIA");
  const [resolutionNotes, setResolutionNotes] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadAll = useCallback(async () => {
    const [lotsRes, incRes] = await Promise.all([
      fetch("/api/m7/lots", { cache: "no-store" }),
      fetch("/api/m7/unreleased-incidents", { cache: "no-store" }),
    ]);
    if (lotsRes.ok) {
      const j = await lotsRes.json();
      setLots(j.lots ?? []);
    }
    if (incRes.ok) {
      const j = await incRes.json();
      setIncidents(j.incidents ?? []);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const loadLotDetail = useCallback(async (lotId: string) => {
    setSelectedLotId(lotId);
    const [tRes, gRes] = await Promise.all([
      fetch(`/api/m7/lots/${lotId}/trace`, { cache: "no-store" }),
      fetch(`/api/m7/lots/${lotId}/gaps`, { cache: "no-store" }),
    ]);
    if (tRes.ok) {
      const tj = await tRes.json();
      setTraceStages(tj.stages ?? []);
    }
    if (gRes.ok) {
      const gj = await gRes.json();
      setGaps(gj.gaps ?? []);
    }
  }, []);

  const handleUploadEvidence = async (lotId: string, file: File | undefined) => {
    if (!file) return;
    setNotice(null);
    const fd = new FormData();
    fd.append("file", file);
    fd.append("evidenceType", "COA");
    const res = await fetch(`/api/m7/lots/${lotId}/evidence`, {
      method: "POST",
      body: fd,
    });
    const j = await res.json();
    if (!res.ok) {
      setNotice({ type: "err", text: j.message || "증빙 업로드 실패" });
      return;
    }
    setNotice({
      type: "ok",
      text: `증빙 등록 완료 (${j.evidence.fileName} · SHA-256 ${j.evidence.fileSha256.slice(0, 12)}…)`,
    });
    await loadAll();
    if (selectedLotId === lotId) await loadLotDetail(lotId);
  };

  const handleDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLotId) {
      setNotice({ type: "err", text: "판정할 LOT를 목록에서 선택하세요." });
      return;
    }
    setNotice(null);
    setAffectedExports([]);
    setRevocationInfo(null);
    const res = await fetch(`/api/m7/lots/${selectedLotId}/decisions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decision,
        decidedByName,
        reason,
        password: password || undefined,
        demoConfirmed: true,
      }),
    });
    const j = await res.json();
    if (!res.ok) {
      setNotice({ type: "err", text: j.message || "시장출하 판정 실패" });
      return;
    }
    setReason("");
    setPassword("");
    if (Array.isArray(j.affectedExports) && j.affectedExports.length > 0) {
      setAffectedExports(j.affectedExports);
    }
    if (j.revocationNotice) {
      setRevocationInfo({
        affectedNotices: j.affectedNotices ?? [],
        revocationNotice: j.revocationNotice,
      });
    }
    setNotice({
      type: "ok",
      text: `시장출하 판정(${j.decision.decision}) 불변 기록 완료 — 판정자: ${j.decision.decidedByName}${
        j.affectedExports?.length
          ? ` · 기존 PASS 엑셀 영향 ${j.affectedExports.length}건 감지`
          : ""
      }${
        j.revocationNotice
          ? ` · 출하 허가 취소 통보(${j.revocationNotice.noticeNo}) 자동 생성`
          : ""
      }`,
    });
    await loadAll();
    await loadLotDetail(selectedLotId);
  };

  const handleGenerateNotice = async () => {
    setNotice(null);
    const res = await fetch("/api/m7/release-notices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manufacturerCode: noticeMfr, markSent: true }),
    });
    const j = await res.json();
    if (!res.ok) {
      setNotice({ type: "err", text: j.message || "출하허가 통보서 발급 실패" });
      return;
    }
    setNotice({
      type: "ok",
      text: `출하허가 통보서(${j.notice.noticeNo}) 발급 완료 — PASS ${j.notice.lotCount}건`,
    });
    window.open(j.downloadUrl, "_blank");
  };

  const handleResolveIncident = async (
    incidentId: string,
    action: "RESOLVED_PASS" | "ESCALATED_RECALL"
  ) => {
    setNotice(null);
    const res = await fetch(`/api/m7/unreleased-incidents/${incidentId}/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action,
        resolutionNote: resolutionNotes[incidentId] ?? "",
      }),
    });
    const j = await res.json();
    if (!res.ok) {
      setNotice({ type: "err", text: j.message || "사건 처리 실패" });
      return;
    }
    setNotice({
      type: "ok",
      text: `무판정 출하 사건(${j.incident.incidentCode}) ${j.incident.status} 처리 완료`,
    });
    await loadAll();
  };

  const handleReverseTrace = async () => {
    if (!traceKeyInput.trim()) return;
    const res = await fetch(
      `/api/m7/lots?traceKey=${encodeURIComponent(traceKeyInput.trim())}`,
      { cache: "no-store" }
    );
    if (!res.ok) return;
    const j = await res.json();
    setTraceMatches(j.matches ?? []);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-indigo-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <ShieldCheck className="h-4 w-4 text-indigo-600" />
              WP-08A 시장출하 판정 · 출하 허가 통보 (제조소 검사 수신과 분리)
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              제조소 검사 PASS와 별개로 COA 증빙 첨부 후 시장출하 PASS를 판정해야 ECOUNT 판매출고 엑셀이 열립니다. 모든 판정·증빙은 DB 불변 기록입니다. 통보서는 누를 때마다 새로 발급되고 이력에 남으니, 판정을 모두 끝낸 뒤 발급하세요.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={noticeMfr}
              onChange={(e) => setNoticeMfr(e.target.value)}
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-semibold"
            >
              <option value="DIA">다이아 (DIA)</option>
              <option value="NEWNNEW">뉴앤뉴 (NEWNNEW)</option>
            </select>
            <button
              type="button"
              onClick={() => void handleGenerateNotice()}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <Download className="h-3.5 w-3.5" />
              출하허가 통보서 발급 (.xlsx)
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

        {revocationInfo?.revocationNotice && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-950">
            <div>
              <div className="font-bold">
                출하 허가 취소 통보 자동 생성 ({revocationInfo.revocationNotice.noticeNo})
              </div>
              <div className="mt-0.5 text-[11px]">
                영향 기존 통보:{" "}
                {revocationInfo.affectedNotices.map((n) => n.noticeNo).join(", ")} — 제조소에 취소 통보를 발송해 출하를 중단하세요.
              </div>
            </div>
            <a
              href={revocationInfo.revocationNotice.downloadUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded bg-rose-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-800"
            >
              <Download className="h-3.5 w-3.5" />
              취소 통보 (.xlsx)
            </a>
          </div>
        )}

        {affectedExports.length > 0 && (
          <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
            <div className="font-bold">
              HOLD/FAIL 이전 PASS로 이미 생성된 ECOUNT 엑셀 영향 목록 ({affectedExports.length}건)
            </div>
            <ul className="mt-1 list-disc pl-4 font-mono text-[11px]">
              {affectedExports.map((a, idx) => (
                <li key={idx}>
                  {a.fileName} ({kstDateTime(a.exportedAt)}) · {a.traceKey}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="px-2.5 py-2">제조소 / 품목</th>
                <th className="px-2.5 py-2">LOT</th>
                <th className="px-2.5 py-2 text-right">완료 / 출하</th>
                <th className="px-2.5 py-2">증빙 (COA)</th>
                <th className="px-2.5 py-2">시장출하 판정</th>
                <th className="px-2.5 py-2">작업</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lots.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-center text-slate-400">
                    등록된 LOT가 없습니다. 생산완료 또는 출하보고 등록 시 LOT가 자동 생성됩니다.
                  </td>
                </tr>
              ) : (
                lots.map((l) => (
                  <tr
                    key={l.id}
                    className={
                      selectedLotId === l.id ? "bg-indigo-50/60" : undefined
                    }
                  >
                    <td className="px-2.5 py-2">
                      <span className="font-semibold">{l.manufacturerCode}</span>{" "}
                      <span className="font-mono text-slate-600">{l.itemCode}</span>
                    </td>
                    <td className="px-2.5 py-2 font-mono font-semibold">
                      {l.normalizedLotNo}
                      {l.leadingZeroWarning && (
                        <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] text-amber-800">
                          0-충돌주의
                        </span>
                      )}
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono">
                      {l.totalCompletedQty.toLocaleString()} /{" "}
                      <span className={l.shippedExceedsCompleted ? "font-bold text-rose-700" : ""}>
                        {l.totalShippedQty.toLocaleString()}
                      </span>
                    </td>
                    <td className="px-2.5 py-2">
                      <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium hover:bg-slate-50">
                        <Upload className="h-3 w-3" />
                        증빙 ({l.evidenceCount})
                        <input
                          type="file"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.currentTarget.value = "";
                            void handleUploadEvidence(l.id, f);
                          }}
                        />
                      </label>
                    </td>
                    <td className="px-2.5 py-2">
                      {l.latestDecision ? (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            l.latestDecision.decision === "PASS"
                              ? "bg-emerald-100 text-emerald-800"
                              : l.latestDecision.decision === "HOLD"
                                ? "bg-amber-100 text-amber-800"
                                : "bg-rose-100 text-rose-800"
                          }`}
                        >
                          {l.latestDecision.decision} ({l.latestDecision.decidedByName})
                        </span>
                      ) : (
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                          미판정
                        </span>
                      )}
                    </td>
                    <td className="px-2.5 py-2">
                      <button
                        type="button"
                        onClick={() => void loadLotDetail(l.id)}
                        className="rounded border border-indigo-300 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
                      >
                        판정·추적 선택
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {selectedLotId && (
          <form
            onSubmit={(e) => void handleDecision(e)}
            className="mt-4 grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 md:grid-cols-5"
          >
            <select
              value={decision}
              onChange={(e) => setDecision(e.target.value as "PASS" | "HOLD" | "FAIL")}
              className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold"
            >
              <option value="PASS">PASS (시장출하 승인)</option>
              <option value="HOLD">HOLD (출하 보류)</option>
              <option value="FAIL">FAIL (불합격)</option>
            </select>
            <input
              type="text"
              placeholder="실제 판정자 성명 *"
              value={decidedByName}
              onChange={(e) => setDecidedByName(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            />
            <input
              type="text"
              placeholder="판정 사유 *"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            />
            <input
              type="password"
              placeholder="비밀번호 재인증 (운영 필수)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <FileCheck2 className="h-3.5 w-3.5" />
              시장출하 판정 저장
            </button>
          </form>
        )}

        {selectedLotId && (traceStages.length > 0 || gaps.length > 0) && (
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-lg border border-slate-200 p-3 text-xs">
              <div className="mb-1.5 font-bold text-slate-800">
                LOT 이력 타임라인 (미구현 단계 구분)
              </div>
              <div className="space-y-1.5">
                {traceStages.map((s) => (
                  <div
                    key={s.stage}
                    className="flex items-center justify-between rounded bg-slate-50 px-2 py-1"
                  >
                    <span className="font-medium text-slate-700">{s.label}</span>
                    {s.implemented ? (
                      <span className="font-mono text-indigo-700">
                        {s.records.length}건
                      </span>
                    ) : (
                      <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600">
                        미구현 ({s.reason})
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 p-3 text-xs">
              <div className="mb-1.5 font-bold text-slate-800">
                누락 기록 점검 (/gaps)
              </div>
              {gaps.length === 0 ? (
                <div className="flex items-center gap-1 text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  누락 기록 없음
                </div>
              ) : (
                <ul className="space-y-1">
                  {gaps.map((g, idx) => (
                    <li
                      key={idx}
                      className={`rounded px-2 py-1 ${
                        g.severity === "ERROR"
                          ? "bg-rose-50 text-rose-800"
                          : "bg-amber-50 text-amber-800"
                      }`}
                    >
                      [{g.code}] {g.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>

      {/* G-2 / G-3: 무판정 출하 사건 */}
      {incidents.filter((i) => !i.incidentType || i.incidentType === "UNRELEASED_SHIPMENT").length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-white p-4 shadow-xs">
          <h4 className="flex items-center gap-2 text-xs font-bold text-amber-900">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            무판정 출하 사건 (
            {
              incidents.filter(
                (i) =>
                  (!i.incidentType || i.incidentType === "UNRELEASED_SHIPMENT") &&
                  i.status === "OPEN"
              ).length
            }
            건 미해소 / 전체{" "}
            {
              incidents.filter(
                (i) => !i.incidentType || i.incidentType === "UNRELEASED_SHIPMENT"
              ).length
            }
            건)
          </h4>
          <div className="mt-2 space-y-2">
            {incidents
              .filter((i) => !i.incidentType || i.incidentType === "UNRELEASED_SHIPMENT")
              .map((inc) => (
              <div
                key={inc.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-mono font-bold">{inc.incidentCode}</span> ·{" "}
                  {inc.manufacturerCode} · {inc.itemCode} · LOT{" "}
                  <span className="font-mono">{inc.normalizedLotNo ?? inc.lotNoRaw ?? "-"}</span> ·{" "}
                  {inc.customerName ?? "-"} (
                  {inc.qty !== null && inc.qty !== undefined
                    ? `${inc.qty.toLocaleString()}EA`
                    : "-"}
                  , {inc.shipDate ?? "-"})
                  <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-semibold">
                    {inc.status}
                  </span>
                  {inc.sameDayRelease && (
                    <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                      당일 허가
                    </span>
                  )}
                </div>
                {inc.status === "OPEN" && (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      placeholder="사후 처리 사유"
                      value={resolutionNotes[inc.id] ?? ""}
                      onChange={(e) =>
                        setResolutionNotes((prev) => ({
                          ...prev,
                          [inc.id]: e.target.value,
                        }))
                      }
                      className="w-44 rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => void handleResolveIncident(inc.id, "RESOLVED_PASS")}
                      className="rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                    >
                      사후 PASS 해소
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleResolveIncident(inc.id, "ESCALATED_RECALL")}
                      className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                    >
                      회수 이관
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* AC-12: ECOUNT 적요 추적 키 역조회 */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-slate-800">
            ECOUNT 적요 추적 키 역조회 (SCM:발주번호:LOT:출하줄키)
          </span>
          <input
            type="text"
            placeholder="SCM:novels-23-1212-01:LOT-261125-6P:..."
            value={traceKeyInput}
            onChange={(e) => setTraceKeyInput(e.target.value)}
            className="min-w-64 flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
          />
          <button
            type="button"
            onClick={() => void handleReverseTrace()}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-900"
          >
            <Search className="h-3.5 w-3.5" />
            역조회
          </button>
        </div>
        {traceMatches.length > 0 && (
          <div className="mt-2 space-y-1 text-xs">
            {traceMatches.map((m, idx) => (
              <div
                key={idx}
                className="rounded border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-mono"
              >
                {m.traceKey} → 발주 {m.productionOrderNo ?? "-"} · LOT {m.lotNo} ·{" "}
                {m.itemCode} · {m.customerName} ({m.qty.toLocaleString()}EA, {m.shipDate})
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
