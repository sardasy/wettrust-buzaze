"use client";

import { useCallback, useEffect, useState } from "react";
import { FileCheck, RefreshCw, Upload } from "lucide-react";

interface CustomerAgg {
  customerKey: string;
  customerCode: string | null;
  customerName: string;
  customerNameAliases: string[];
  lineCount: number;
  totalShippedQty: number;
}

interface LotAgg {
  manufacturerCode: string;
  itemCode: string;
  lotNo: string;
  lineCount: number;
  totalShippedQty: number;
  returnsExcludedNote: string;
}

interface ReconLine {
  id: string;
  shipmentLineId: string | null;
  traceKey: string | null;
  customerCode: string | null;
  customerName: string;
  itemCode: string;
  lotNo: string | null;
  shipDate: string | null;
  shippedQty: number;
  erpQty: number;
  qtyDiff: number;
  expectedSupply: number | null;
  erpSupply: number | null;
  expectedVat: number | null;
  erpVat: number | null;
  expectedTotal: number | null;
  erpTotal: number | null;
  amountDiff: number | null;
  status: string;
  note: string | null;
}

interface ReconBatch {
  id: string;
  fileName: string;
  periodFrom: string | null;
  periodTo: string | null;
  uploadedAt: string;
  totalErpRows: number;
  duplicateErpRows: number;
  matchedCount: number;
  notExportedCount: number;
  unreflectedCount: number;
  partialCount: number;
  overReflectedCount: number;
  amountMismatchCount: number;
  reviewRequiredCount: number;
  erpOnlyCount: number;
  lines: ReconLine[];
}

export function SalesReconAndSummaryPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const [byCustomer, setByCustomer] = useState<CustomerAgg[]>([]);
  const [byLot, setByLot] = useState<LotAgg[]>([]);
  const [returnsNote, setReturnsNote] = useState("반품 미반영(수기 대장 참조)");
  const [reconBatches, setReconBatches] = useState<ReconBatch[]>([]);
  const [periodFrom, setPeriodFrom] = useState("");
  const [periodTo, setPeriodTo] = useState("");
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [sumRes, reconRes] = await Promise.all([
        fetch("/api/m7/shipments/summary", { cache: "no-store" }),
        fetch("/api/m7/sales-recon", { cache: "no-store" }),
      ]);
      if (sumRes.ok) {
        const j = await sumRes.json();
        setByCustomer(j.byCustomer ?? []);
        setByLot(j.byLot ?? []);
        if (j.returnsExcludedNote) setReturnsNote(j.returnsExcludedNote);
      }
      if (reconRes.ok) {
        const j = await reconRes.json();
        setReconBatches(j.batches ?? []);
      }
    } finally {
      setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const handleUploadRecon = async (file: File | undefined) => {
    if (!file) return;
    setLoading(true);
    setNotice(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      if (periodFrom) fd.append("from", periodFrom);
      if (periodTo) fd.append("to", periodTo);
      const res = await fetch("/api/m7/sales-recon", { method: "POST", body: fd });
      const j = await res.json();
      if (!res.ok) throw new Error(j.message || "판매전표 대사 실패");
      const b = j.batch as ReconBatch;
      setNotice({
        type:
          b.overReflectedCount > 0 ||
          b.amountMismatchCount > 0 ||
          b.unreflectedCount > 0 ||
          b.reviewRequiredCount > 0
            ? "err"
            : "ok",
        text: j.duplicate
          ? `동일한 ECOUNT 판매현황 파일이 이미 대사되어 있습니다 (${file.name}).`
          : `판매전표 대사 완료 — 일치 ${b.matchedCount} · 엑셀미생성 ${b.notExportedCount} · 미반영 ${b.unreflectedCount} · 부분 ${b.partialCount} · 초과차이 ${b.overReflectedCount} · 금액불일치 ${b.amountMismatchCount} · 확인대기 ${b.reviewRequiredCount} · ERP단독 ${b.erpOnlyCount}${b.duplicateErpRows > 0 ? ` (중복행 ${b.duplicateErpRows}건 제외)` : ""}`,
      });
      await load();
    } catch (e) {
      setNotice({ type: "err", text: e instanceof Error ? e.message : "대사 오류" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* 출하 조회: 고객별(거래처코드 기준) & LOT별 출하량 */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              WP-07 출하 집계 (고객별 거래처코드 기준 · LOT별 출하량)
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              원출하 행 기준 집계(엑셀 재다운로드 중복 없음) ·{" "}
              <span className="font-semibold text-amber-800">{returnsNote}</span>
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

        <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <div className="mb-1.5 text-xs font-bold text-slate-700">
              고객별 출하 집계 (ECOUNT 거래처코드 기준)
            </div>
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                <tr>
                  <th className="px-2.5 py-1.5">거래처코드</th>
                  <th className="px-2.5 py-1.5">고객명</th>
                  <th className="px-2.5 py-1.5 text-right">출하 행</th>
                  <th className="px-2.5 py-1.5 text-right">출하수량</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {initialLoading ? (
                  <tr>
                    <td colSpan={4} className="px-2.5 py-3 text-center text-slate-400">
                      출하 집계 불러오는 중...
                    </td>
                  </tr>
                ) : byCustomer.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-2.5 py-3 text-center text-slate-400">
                      출하 내역 없음
                    </td>
                  </tr>
                ) : (
                  byCustomer.map((c) => (
                    <tr key={c.customerKey}>
                      <td className="px-2.5 py-1.5 font-mono text-indigo-700">
                        {c.customerCode ?? "미확정"}
                      </td>
                      <td className="px-2.5 py-1.5">
                        {c.customerName}
                        {c.customerNameAliases.length > 1 && (
                          <span className="ml-1 text-[10px] text-slate-400">
                            ({c.customerNameAliases.join(", ")})
                          </span>
                        )}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono">{c.lineCount}</td>
                      <td className="px-2.5 py-1.5 text-right font-mono font-semibold">
                        {c.totalShippedQty.toLocaleString("ko-KR")} EA
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div>
            <div className="mb-1.5 text-xs font-bold text-slate-700">
              LOT별 출하량 ({returnsNote})
            </div>
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                <tr>
                  <th className="px-2.5 py-1.5">제조소 / 품목</th>
                  <th className="px-2.5 py-1.5">LOT</th>
                  <th className="px-2.5 py-1.5 text-right">출하 행</th>
                  <th className="px-2.5 py-1.5 text-right">출하수량</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {initialLoading ? (
                  <tr>
                    <td colSpan={4} className="px-2.5 py-3 text-center text-slate-400">
                      LOT별 출하량 불러오는 중...
                    </td>
                  </tr>
                ) : byLot.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-2.5 py-3 text-center text-slate-400">
                      출하 내역 없음
                    </td>
                  </tr>
                ) : (
                  byLot.map((l, idx) => (
                    <tr key={idx}>
                      <td className="px-2.5 py-1.5">
                        <span className="font-semibold">{l.manufacturerCode}</span>{" "}
                        <span className="font-mono text-slate-600">{l.itemCode}</span>
                      </td>
                      <td className="px-2.5 py-1.5 font-mono font-semibold">{l.lotNo}</td>
                      <td className="px-2.5 py-1.5 text-right font-mono">{l.lineCount}</td>
                      <td className="px-2.5 py-1.5 text-right font-mono font-semibold">
                        {l.totalShippedQty.toLocaleString("ko-KR")} EA
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* ECOUNT 판매전표 대사 */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
              <FileCheck className="h-4 w-4 text-emerald-600" />
              ECOUNT 판매전표 대사 (수량 초과차이 · 0원 오차 금액 대사)
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              ECOUNT 판매현황 엑셀(.xlsx)을 올리면 적요 추적 키(SCM:...)로 원출하 행과 자동 대사합니다.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={periodFrom}
              onChange={(e) => setPeriodFrom(e.target.value)}
              aria-label="대사 시작일"
              className="rounded-lg border border-slate-300 px-2 py-1 text-xs"
            />
            <span className="text-xs text-slate-400">~</span>
            <input
              type="date"
              value={periodTo}
              onChange={(e) => setPeriodTo(e.target.value)}
              aria-label="대사 종료일"
              className="rounded-lg border border-slate-300 px-2 py-1 text-xs"
            />
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
            <Upload className="h-3.5 w-3.5" />
            ECOUNT 판매현황 업로드 (.xlsx)
            <input
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              disabled={loading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.currentTarget.value = "";
                void handleUploadRecon(f);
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

        {reconBatches.map((b) => {
          const totalErpQty = b.lines.reduce((s, l) => s + l.erpQty, 0);
          const totalShippedQty = b.lines.reduce((s, l) => s + l.shippedQty, 0);
          const totalErpSupply = b.lines.reduce((s, l) => s + (l.erpSupply ?? 0), 0);
          const totalErpVat = b.lines.reduce((s, l) => s + (l.erpVat ?? 0), 0);
          const totalErpGrand = b.lines.reduce((s, l) => s + (l.erpTotal ?? 0), 0);
          return (
          <div key={b.id} className="mt-3 overflow-hidden rounded-lg border border-slate-200">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-3 py-2 text-xs">
              <span className="font-bold text-slate-800">{b.fileName}</span>
              <span className="font-mono text-[11px] text-slate-600">
                {b.periodFrom || b.periodTo ? `[${b.periodFrom ?? ""}~${b.periodTo ?? ""}] ` : ""}
                일치 {b.matchedCount} · 엑셀미생성 {b.notExportedCount} · 미반영 {b.unreflectedCount} · 부분{" "}
                {b.partialCount} · 초과차이 {b.overReflectedCount} · 금액불일치 {b.amountMismatchCount} · 확인대기{" "}
                {b.reviewRequiredCount} · ERP단독 {b.erpOnlyCount}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 border-b border-slate-100 bg-indigo-50/40 px-3 py-2 text-[11px] sm:grid-cols-4">
              <div>
                <span className="text-slate-500">ERP 수량 (출하)</span>
                <div className="font-mono font-bold text-slate-900">
                  {totalErpQty.toLocaleString("ko-KR")} Pack{" "}
                  <span className="font-normal text-slate-500">
                    ({totalShippedQty.toLocaleString("ko-KR")})
                  </span>
                </div>
              </div>
              <div>
                <span className="text-slate-500">ERP 공급가액 합계</span>
                <div className="font-mono font-bold text-slate-900">
                  {totalErpSupply.toLocaleString("ko-KR")}원
                </div>
              </div>
              <div>
                <span className="text-slate-500">ERP 부가세 합계</span>
                <div className="font-mono font-bold text-slate-900">
                  {totalErpVat.toLocaleString("ko-KR")}원
                </div>
              </div>
              <div>
                <span className="text-slate-500">ERP 합계 (VAT 포함)</span>
                <div className="font-mono font-bold text-indigo-700">
                  {totalErpGrand.toLocaleString("ko-KR")}원
                </div>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-white text-[11px] font-semibold text-slate-600">
                  <tr className="border-b border-slate-100">
                    <th className="px-2.5 py-1.5">거래처</th>
                    <th className="px-2.5 py-1.5">품목 / LOT</th>
                    <th className="px-2.5 py-1.5 text-right">출하 / ERP</th>
                    <th className="px-2.5 py-1.5 text-right">ERP 합계</th>
                    <th className="px-2.5 py-1.5 text-right">수량 차이</th>
                    <th className="px-2.5 py-1.5 text-right">금액 차이</th>
                    <th className="px-2.5 py-1.5">판정</th>
                    <th className="px-2.5 py-1.5">비고</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {b.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="px-2.5 py-1.5">
                        {l.customerName}{" "}
                        <span className="font-mono text-[10px] text-slate-500">
                          {l.customerCode ?? ""}
                        </span>
                      </td>
                      <td className="px-2.5 py-1.5 font-mono">
                        {l.itemCode} {l.lotNo ? `· ${l.lotNo}` : ""}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono">
                        {l.shippedQty.toLocaleString()} / {l.erpQty.toLocaleString()}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono text-slate-700">
                        {l.erpTotal !== null ? `${l.erpTotal.toLocaleString("ko-KR")}원` : "-"}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono font-bold">
                        {l.qtyDiff > 0 ? `+${l.qtyDiff.toLocaleString()}` : l.qtyDiff.toLocaleString()}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono font-bold">
                        {l.amountDiff === null
                          ? "-"
                          : `${l.amountDiff > 0 ? "+" : ""}${l.amountDiff.toLocaleString("ko-KR")}원`}
                      </td>
                      <td className="px-2.5 py-1.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            l.status === "MATCHED"
                              ? "bg-emerald-100 text-emerald-800"
                              : l.status === "OVER_REFLECTED" || l.status === "AMOUNT_MISMATCH"
                                ? "bg-rose-100 text-rose-800"
                                : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {l.status}
                        </span>
                      </td>
                      <td className="px-2.5 py-1.5 text-[11px] text-slate-600">{l.note ?? "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          );
        })}
      </div>
    </div>
  );
}
