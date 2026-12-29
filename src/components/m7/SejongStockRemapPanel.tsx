"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Link2, RefreshCw } from "lucide-react";

interface UnmatchedRowView {
  warehouseCode: string;
  itemCode: string;
  itemName: string | null;
  qty: string;
  usable: boolean;
  suggestedBomCode: string | null;
  suggestedBomName: string | null;
  matchScore: number;
}

interface BomMaterialOption {
  ecountCode: string;
  name: string;
  spec: string | null;
}

export function SejongStockRemapPanel({
  refreshKey,
  onRemapped,
}: {
  refreshKey: string;
  onRemapped: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [unmatchedRows, setUnmatchedRows] = useState<UnmatchedRowView[]>([]);
  const [sejongCount, setSejongCount] = useState(0);
  const [excludedCount, setExcludedCount] = useState(0);
  const [bomMaterials, setBomMaterials] = useState<BomMaterialOption[]>([]);
  const [pickByCode, setPickByCode] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [busyCode, setBusyCode] = useState<string | null>(null);

  const loadUnmatched = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/m7/stock/unmatched", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        unmatchedRows: UnmatchedRowView[];
        sejongUnmatchedCount: number;
        excludedFinishedCount?: number;
        bomMaterials: BomMaterialOption[];
      };
      const rows = json.unmatchedRows ?? [];
      setUnmatchedRows(rows);
      setSejongCount(json.sejongUnmatchedCount ?? 0);
      setBomMaterials(json.bomMaterials ?? []);
      setExcludedCount(json.excludedFinishedCount ?? 0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUnmatched();
  }, [loadUnmatched, refreshKey]);

  const handleRemap = async (sourceItemCode: string) => {
    const targetBomMaterialCode = (pickByCode[sourceItemCode] ?? "").trim();
    if (!targetBomMaterialCode) {
      setNotice({ type: "err", text: `${sourceItemCode}에 매핑할 BOM 자재 품번을 먼저 선택하세요.` });
      return;
    }
    setNotice(null);
    setBusyCode(sourceItemCode);
    try {
      const res = await fetch("/api/m7/stock/unmatched", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceItemCode, targetBomMaterialCode }),
      });
      const json = await res.json();
      if (!res.ok) {
        setNotice({ type: "err", text: json.message || "매핑 저장 실패" });
        return;
      }
      setNotice({
        type: "ok",
        text: `${sourceItemCode} → ${targetBomMaterialCode}(${json.targetName}) 매핑 완료 (${json.remappedRows}행 즉시 반영). MRP를 재실행하면 세종 가용재고에 바로 반영됩니다.`,
      });
      await loadUnmatched();
      onRemapped();
    } catch (e) {
      setNotice({ type: "err", text: e instanceof Error ? e.message : "매핑 오류" });
    } finally {
      setBusyCode(null);
    }
  };

  if (unmatchedRows.length === 0) return null;

  return (
    <div className="w-full rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 font-semibold text-amber-900 hover:text-amber-700"
        >
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
          <span>
            BOM 미매칭 현재고 {unmatchedRows.length}건
            {sejongCount > 0 ? ` (세종 창고 ${sejongCount}건)` : ""} — 같은 자재인지 확인하고 매핑
          </span>
        </button>
        <button
          type="button"
          onClick={() => void loadUnmatched()}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px] text-amber-800 hover:bg-amber-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          새로고침
        </button>
      </div>

      {notice && (
        <div
          className={`mt-2 flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-[11px] ${
            notice.type === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {notice.type === "ok" ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {open && (
        <p className="mt-2 text-[11px] text-slate-600">
          추천은 이름이 비슷한 자재일 뿐입니다. 같은 자재인지 확인하고 직접 고르세요. 매핑하면 다음 재고 파일에도 계속 적용됩니다.
          {excludedCount > 0 ? ` 완제품·상품 ${excludedCount}건은 자재가 아니라서 목록에서 뺐습니다.` : ""}
        </p>
      )}
      {open && (
        <div className="mt-2 max-h-72 overflow-y-auto rounded border border-amber-200 bg-white">
          <table className="w-full text-left text-[11px]">
            <thead className="sticky top-0 bg-amber-50/90 font-semibold text-slate-600">
              <tr>
                <th className="px-2.5 py-1.5">창고</th>
                <th className="px-2.5 py-1.5">현재고 품목코드 / 품명</th>
                <th className="px-2.5 py-1.5 text-right">재고 수량</th>
                <th className="px-2.5 py-1.5">매핑할 BOM 자재 품번</th>
                <th className="px-2.5 py-1.5">적용</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {unmatchedRows.slice(0, 40).map((r) => (
                <tr key={`${r.warehouseCode}-${r.itemCode}`}>
                  <td className="px-2.5 py-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 font-semibold ${
                        r.warehouseCode === "W-SJ"
                          ? "bg-sky-100 text-sky-800"
                          : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {r.warehouseCode === "W-SJ" ? "세종 (W-SJ)" : r.warehouseCode}
                    </span>
                  </td>
                  <td className="px-2.5 py-1.5">
                    <div className="font-mono font-semibold text-slate-800">{r.itemCode}</div>
                    {r.itemName && <div className="text-[10px] text-slate-500">{r.itemName}</div>}
                  </td>
                  <td className="px-2.5 py-1.5 text-right font-mono font-semibold text-slate-800">
                    {Number(r.qty).toLocaleString("ko-KR")}
                  </td>
                  <td className="px-2.5 py-1.5">
                    <select
                      value={pickByCode[r.itemCode] ?? ""}
                      onChange={(e) => setPickByCode((p) => ({ ...p, [r.itemCode]: e.target.value }))}
                      className="w-56 rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px]"
                    >
                      <option value="">BOM 자재 선택...</option>
                      {r.suggestedBomCode && (
                        <option value={r.suggestedBomCode}>
                          ★ 추천: {r.suggestedBomCode} · {r.suggestedBomName}
                        </option>
                      )}
                      {bomMaterials.map((bm) => (
                        <option key={bm.ecountCode} value={bm.ecountCode}>
                          {bm.ecountCode} · {bm.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2.5 py-1.5">
                    <button
                      type="button"
                      disabled={busyCode === r.itemCode || !pickByCode[r.itemCode]}
                      onClick={() => void handleRemap(r.itemCode)}
                      className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
                    >
                      <Link2 className="h-3 w-3" />
                      {busyCode === r.itemCode ? "반영 중..." : "매핑 적용"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
