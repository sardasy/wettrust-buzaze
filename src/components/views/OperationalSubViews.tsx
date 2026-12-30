"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Calendar,
  Clock,
  FileSearch,
  Layers,
  Search,
  ShieldCheck,
} from "lucide-react";
import type { OverdueOrderView } from "../procurement/types";
import { filterProductionScheduleOrders } from "./order-filters";
import { kstDate } from "@/modules/m7/shared/time";

export interface M7LightOverview {
  bomVersions: {
    id: string;
    finishedItemCode: string;
    finishedItemName: string | null;
    finishedItemSpec: string | null;
    versionNo: number;
    status: string;
    sourceDoc: string;
    createdAt: string;
    lineCount: number;
  }[];
  productionOrders: {
    id: string;
    orderNo: string;
    orderedOn: string;
    manufacturer: { id: string; code: string; name: string };
    lines: {
      id: string;
      lineNo: number;
      finishedItemCode: string;
      finishedItemName: string | null;
      finishedItemSpec: string | null;
      orderQty: number;
      completedQty: number;
      dueDate: string;
      status: string;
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
    lines: {
      id: string;
      materialItemCode: string;
      materialItemName: string | null;
      manufacturerId: string;
      netRequirement: string;
      suggestedQty: string;
      needDate: string | null;
      orderByDate: string | null;
      urgent: boolean;
    }[];
  } | null;
  issues: {
    id: string;
    kind: string;
    materialItemCode: string;
    materialItemName: string | null;
    warehouseCode: string;
    expectedQty: string | null;
    actualQty: string | null;
    diffQty: string | null;
    status: string;
    openedAt: string;
  }[];
}

export function useM7LightOverview(refreshKey = 0) {
  const [data, setData] = useState<M7LightOverview | null>(null);
  useEffect(() => {
    fetch("/api/m7/overview", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && setData(j))
      .catch(() => {});
  }, [refreshKey]);
  return data;
}

export function ProductionScheduleView({
  mode,
  overdueOrders,
}: {
  mode: "schedule" | "delays";
  overdueOrders: OverdueOrderView[];
}) {
  const data = useM7LightOverview();
  const [manufacturerId, setManufacturerId] = useState("");
  const today = kstDate(new Date());

  const orders = data?.productionOrders ?? [];
  const manufacturers = [...new Map(orders.map(({ manufacturer }) => [manufacturer.id, manufacturer])).values()]
    .sort((a, b) => a.name.localeCompare(b.name, "ko"));
  const scheduleManufacturerId = mode === "schedule" ? manufacturerId : "";
  const lines = filterProductionScheduleOrders(orders, scheduleManufacturerId).flatMap((po) =>
    po.lines.map((l) => ({
      ...l,
      orderNo: po.orderNo,
      manufacturerName: po.manufacturer.name,
      progressPct: l.orderQty > 0 ? Math.min(100, Math.round((l.completedQty / l.orderQty) * 100)) : 0,
      isDelayed: l.status !== "COMPLETED" && l.dueDate < today,
    }))
  );

  const urgentMrp = (data?.latestMrpRun?.lines ?? []).filter((l) => l.urgent);

  return (
    <div className="space-y-4">
      {mode === "delays" && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-rose-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-semibold text-rose-700">납기 경과 생산발주</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">
              {lines.filter((l) => l.isDelayed).length}건
            </p>
          </div>
          <div className="rounded-xl border border-amber-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-semibold text-amber-700">MRP 긴급 발주 자재</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">{urgentMrp.length}건</p>
          </div>
          <div className="rounded-xl border border-indigo-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-semibold text-indigo-700">부자재 주간 미납 (+14일)</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">{overdueOrders.length}건</p>
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <h3 className="flex items-center gap-2 text-xs font-bold text-slate-800">
            <Calendar className="h-4 w-4 text-indigo-600" />
            {mode === "schedule" ? "제조소별 생산 일정 및 진행률" : "납기 지연 · 임박 생산발주"}
          </h3>
          {mode === "schedule" && (
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
              제조소
              <select
                value={manufacturerId}
                onChange={(event) => setManufacturerId(event.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="">전체 제조소</option>
                {manufacturers.map((manufacturer) => (
                  <option key={manufacturer.id} value={manufacturer.id}>{manufacturer.name}</option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="px-3 py-2">발주번호</th>
                <th className="px-3 py-2">제조소</th>
                <th className="px-3 py-2">완제품명 (품번)</th>
                <th className="px-3 py-2">납기일</th>
                <th className="px-3 py-2 text-right">완료 / 발주</th>
                <th className="px-3 py-2">진행률</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lines.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                    {scheduleManufacturerId
                      ? "선택한 제조소의 생산 일정이 없습니다."
                      : '등록된 생산 일정이 없습니다. "생산관리 > 생산발주현황"에서 생산발주를 등록하세요.'}
                  </td>
                </tr>
              ) : (
                lines
                  .filter((l) => {
                    if (mode !== "delays") return true;
                    if (l.isDelayed) return true;
                    if (l.status === "COMPLETED") return false;
                    const dueMs = Date.parse(`${l.dueDate}T00:00:00Z`);
                    if (Number.isNaN(dueMs)) return false;
                    const daysUntilDue = Math.ceil((dueMs - Date.now()) / 86_400_000);
                    return daysUntilDue <= 7;
                  })
                  .map((l) => (
                    <tr key={l.id} className="hover:bg-slate-50/60">
                      <td className="px-3 py-2 font-mono font-semibold">{l.orderNo}-{l.lineNo}</td>
                      <td className="px-3 py-2">{l.manufacturerName}</td>
                      <td className="px-3 py-2">
                        <div className="font-semibold text-slate-900">
                          {l.finishedItemName ?? l.finishedItemCode}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">{l.finishedItemCode}</div>
                      </td>
                      <td className="px-3 py-2">
                        <span className={l.isDelayed ? "font-bold text-rose-600" : ""}>{l.dueDate}</span>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {l.completedQty.toLocaleString("ko-KR")} / {l.orderQty.toLocaleString("ko-KR")}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          <div className="h-2 w-24 overflow-hidden rounded-full bg-slate-100">
                            <div
                              className="h-full bg-indigo-600"
                              style={{ width: `${l.progressPct}%` }}
                            />
                          </div>
                          <span className="text-[11px] font-semibold text-slate-600">
                            {l.progressPct}%
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {mode === "delays" && urgentMrp.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-amber-200 bg-white shadow-xs">
          <div className="flex items-center gap-2 border-b border-amber-100 bg-amber-50/60 px-4 py-3">
            <AlertTriangle className="h-4 w-4 text-amber-700" />
            <h3 className="text-xs font-bold text-amber-900">MRP 긴급 발주 필요 자재</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                <tr>
                  <th className="px-3 py-2">자재명 (품번)</th>
                  <th className="px-3 py-2 text-right">순소요</th>
                  <th className="px-3 py-2 text-right">발주 권고</th>
                  <th className="px-3 py-2">필요일 / 발주마감일</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {urgentMrp.map((m) => (
                  <tr key={m.id}>
                    <td className="px-3 py-2">
                      <div className="font-semibold text-slate-900">
                        {m.materialItemName ?? m.materialItemCode}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">{m.materialItemCode}</div>
                    </td>
                    <td className="px-3 py-2 text-right font-semibold text-rose-700">
                      {Number(m.netRequirement).toLocaleString("ko-KR")}
                    </td>
                    <td className="px-3 py-2 text-right font-bold text-violet-700">
                      {Number(m.suggestedQty).toLocaleString("ko-KR")}
                    </td>
                    <td className="px-3 py-2">
                      {m.needDate ?? "-"} / <span className="font-bold text-rose-600">{m.orderByDate ?? "-"}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export function StockDiffView({ refreshKey = 0 }: { refreshKey?: number }) {
  const data = useM7LightOverview(refreshKey);
  const issues = data?.issues ?? [];

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-4 text-xs text-sky-900">
        <strong>재고차이 확인 (ECOUNT · 제조소 · 세종):</strong> 생산완료 차감 전기 후 예상 재고 부족(
        <code>NEGATIVE_PROJECTED</code>) 및 일일·월말 재고 대조 차이(<code>ECOUNT_MISMATCH</code>,{" "}
        <code>MONTHLY_RETURN_DIFF</code>)가 자동 집계됩니다.
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-100 px-4 py-3">
          <h3 className="text-xs font-bold text-slate-800">재고 대조 · 차이 알림 목록 ({issues.length}건)</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="px-3 py-2">유형</th>
                <th className="px-3 py-2">창고코드</th>
                <th className="px-3 py-2">자재명 (품번)</th>
                <th className="px-3 py-2 text-right">예상재고</th>
                <th className="px-3 py-2 text-right">실재고</th>
                <th className="px-3 py-2 text-right">차이</th>
                <th className="px-3 py-2">상태</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {issues.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                    현재 발생한 재고 차이 알림이 없습니다.
                  </td>
                </tr>
              ) : (
                issues.map((i) => (
                  <tr key={i.id} className="hover:bg-slate-50/60">
                    <td className="px-3 py-2 font-mono font-semibold text-rose-700">{i.kind}</td>
                    <td className="px-3 py-2 font-mono">{i.warehouseCode}</td>
                    <td className="px-3 py-2">
                      <div className="font-semibold text-slate-900">
                        {i.materialItemName ?? i.materialItemCode}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">{i.materialItemCode}</div>
                    </td>
                    <td className="px-3 py-2 text-right">{i.expectedQty ?? "-"}</td>
                    <td className="px-3 py-2 text-right">{i.actualQty ?? "-"}</td>
                    <td className="px-3 py-2 text-right font-semibold">{i.diffQty ?? "-"}</td>
                    <td className="px-3 py-2">
                      <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                        {i.status === "OPEN" ? "미해결" : "해결됨"}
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

export function LotTrackingView() {
  const data = useM7LightOverview();
  const [query, setQuery] = useState("");
  const [qaLots, setQaLots] = useState<
    Array<{
      id: string;
      lotNo: string | null;
      inspectedOn: string;
      manufacturerCode: string;
      productionOrderNo: string | null;
      itemCode: string;
      itemName: string;
      qty: string | null;
      result: string;
    }>
  >([]);
  const [shipLots, setShipLots] = useState<
    Array<{
      id: string;
      lotNo: string | null;
      shipDate: string;
      manufacturerCode: string;
      orderNo: string | null;
      ecountItemCode: string | null;
      rawItemName: string;
      qty: string;
    }>
  >([]);

  useEffect(() => {
    fetch("/api/m7/quality-records", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.records) setQaLots(j.records);
      })
      .catch(() => {});
    fetch("/api/m7/shipments", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.batches) {
          const flat = (j.batches as Array<{ manufacturerCode: string; lines: Array<{ id: string; lotNo: string | null; shipDate: string; orderNo: string | null; ecountItemCode: string | null; rawItemName: string; qty: string }> }>).flatMap(
            (b) =>
              b.lines.map((l) => ({
                ...l,
                manufacturerCode: b.manufacturerCode,
              }))
          );
          setShipLots(flat);
        }
      })
      .catch(() => {});
  }, []);

  const q = query.trim().toLowerCase();

  const lots = [
    ...(data?.productionOrders ?? []).flatMap((po) =>
      po.lines.flatMap((l) =>
        l.completions.map((c) => ({
          id: `comp-${c.id}`,
          source: "생산완료" as const,
          lotNo: c.lotNo,
          eventDate: c.completedOn,
          manufacturerName: po.manufacturer.name,
          orderNo: po.orderNo,
          finishedItemCode: l.finishedItemCode,
          finishedItemName: l.finishedItemName,
          qty: c.qty,
          extra: "완료",
        }))
      )
    ),
    ...qaLots
      .filter((r) => Boolean(r.lotNo))
      .map((r) => ({
        id: `qa-${r.id}`,
        source: "품질·COA" as const,
        lotNo: r.lotNo,
        eventDate: r.inspectedOn,
        manufacturerName: r.manufacturerCode,
        orderNo: r.productionOrderNo ?? "-",
        finishedItemCode: r.itemCode,
        finishedItemName: r.itemName,
        qty: r.qty ? Number(r.qty) : 0,
        extra: r.result,
      })),
    ...shipLots
      .filter((r) => Boolean(r.lotNo))
      .map((r) => ({
        id: `ship-${r.id}`,
        source: "출하보고" as const,
        lotNo: r.lotNo,
        eventDate: r.shipDate,
        manufacturerName: r.manufacturerCode,
        orderNo: r.orderNo ?? "-",
        finishedItemCode: r.ecountItemCode ?? "-",
        finishedItemName: r.rawItemName,
        qty: Number(r.qty),
        extra: "출하",
      })),
  ];

  const filtered = lots.filter((x) => {
    if (!q) return true;
    return [x.lotNo ?? "", x.orderNo, x.manufacturerName, x.finishedItemCode, x.finishedItemName ?? "", x.source]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-xs">
        <Search className="h-4 w-4 text-slate-400" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="LOT 번호, 완제품명, 품번, 제조소, 구분(생산완료/품질/출하)으로 추적 검색..."
          className="w-full text-xs text-slate-800 focus:outline-none"
        />
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          <h3 className="text-xs font-bold text-slate-800">통합 LOT 이력 — 생산완료 · 품질 · 출하 ({filtered.length}건)</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="px-3 py-2">구분</th>
                <th className="px-3 py-2">LOT 번호</th>
                <th className="px-3 py-2">일자</th>
                <th className="px-3 py-2">제조소</th>
                <th className="px-3 py-2">발주번호</th>
                <th className="px-3 py-2">완제품명 (품번)</th>
                <th className="px-3 py-2 text-right">수량 / 상태</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                    조회된 LOT 이력이 없습니다.
                  </td>
                </tr>
              ) : (
                filtered.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/60">
                    <td className="px-3 py-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          r.source === "생산완료"
                            ? "bg-indigo-100 text-indigo-800"
                            : r.source === "품질·COA"
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-sky-100 text-sky-800"
                        }`}
                      >
                        {r.source}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono font-bold text-indigo-700">{r.lotNo ?? "-"}</td>
                    <td className="px-3 py-2">{r.eventDate}</td>
                    <td className="px-3 py-2">{r.manufacturerName}</td>
                    <td className="px-3 py-2 font-mono">{r.orderNo}</td>
                    <td className="px-3 py-2">
                      <div className="font-semibold text-slate-900">
                        {r.finishedItemName ?? r.finishedItemCode}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">{r.finishedItemCode}</div>
                    </td>
                    <td className="px-3 py-2 text-right font-semibold">
                      {r.qty.toLocaleString("ko-KR")} EA
                      <span className="ml-1.5 text-[10px] text-slate-500">({r.extra})</span>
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

export function DocumentSearchView() {
  const data = useM7LightOverview();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  const docs = (data?.bomVersions ?? []).filter((v) => {
    if (!q) return true;
    return [v.finishedItemCode, v.finishedItemName ?? "", v.sourceDoc ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-xs">
        <FileSearch className="h-4 w-4 text-indigo-500" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="품목코드, 제품명, 제품공급기준서 파일명으로 검색..."
          className="w-full text-xs text-slate-800 focus:outline-none"
        />
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <h3 className="text-xs font-bold text-slate-800">
            품목코드 기반 승인 기준서 · BOM 근거 문서 ({docs.length}건)
          </h3>
          <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
            NAS 경로 연동 예정 (8순위)
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="px-3 py-2">품목코드</th>
                <th className="px-3 py-2">완제품명 (규격)</th>
                <th className="px-3 py-2">근거 문서 / Rev</th>
                <th className="px-3 py-2">버전 · 상태</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {docs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-slate-400">
                    검색 결과가 없습니다.
                  </td>
                </tr>
              ) : (
                docs.map((d) => (
                  <tr key={d.id} className="hover:bg-slate-50/60">
                    <td className="px-3 py-2 font-mono font-semibold text-indigo-700">
                      {d.finishedItemCode}
                    </td>
                    <td className="px-3 py-2">
                      <span className="font-semibold text-slate-900">
                        {d.finishedItemName ?? d.finishedItemCode}
                      </span>
                      {d.finishedItemSpec && (
                        <span className="ml-1.5 text-[11px] text-slate-500">({d.finishedItemSpec})</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-slate-700">{d.sourceDoc || "-"}</td>
                    <td className="px-3 py-2">
                      v{d.versionNo} · {d.status}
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

export function ModulePlaceholderView({
  title,
  priority,
  sourceSystem,
  description,
  nextStep,
}: {
  title: string;
  priority: string;
  sourceSystem: string;
  description: string;
  nextStep: string;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-8 shadow-xs">
      <div className="flex items-start gap-4">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
          <Layers className="h-5 w-5" />
        </div>
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-slate-900">{title}</h2>
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
              {priority}
            </span>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
              연동 원본: {sourceSystem}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-slate-600">{description}</p>
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-indigo-100 bg-indigo-50/50 px-3 py-2 text-xs text-indigo-900">
            <Clock className="h-4 w-4 shrink-0 text-indigo-600" />
            <span>
              <strong>통합 준비 안내:</strong> {nextStep}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
