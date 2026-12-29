"use client";

import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  ChevronDown,
  ChevronRight,
  Layers,
  List,
  ShoppingCart,
} from "lucide-react";
import {
  classifyMrpUrgency,
  filterMrpLines,
  groupMrpLinesByOrder,
  type MrpFilterState,
  type MrpLineView,
} from "./mrp-grouping";
import { kstDate, kstDateTime } from "@/modules/m7/shared/time";

interface MrpResultPanelProps {
  latestMrpRun: {
    id: string;
    runAt: string;
    runBy: string;
    resultHash: string;
    lines: MrpLineView[];
  } | null;
  manufacturers: { id: string; code: string; name: string }[];
  vendors: { id: string; name: string }[];
  mfrNameById: Map<string, string>;
  globalSearchQuery: string;
  draftLineCount: number;
  loading: boolean;
  mrpSelected: Set<string>;
  setMrpSelected: React.Dispatch<React.SetStateAction<Set<string>>>;
  vendorPick: Record<string, string>;
  setVendorPick: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  pricePick: Record<string, string>;
  setPricePick: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  deliveryDate: string;
  setDeliveryDate: (value: string) => void;
  mrpNotice: { type: "ok" | "err"; text: string } | null;
  onAdoptMrp: () => void;
}

export function MrpResultPanel({
  latestMrpRun,
  manufacturers,
  vendors,
  mfrNameById,
  globalSearchQuery,
  draftLineCount,
  loading,
  mrpSelected,
  setMrpSelected,
  vendorPick,
  setVendorPick,
  pricePick,
  setPricePick,
  deliveryDate,
  setDeliveryDate,
  mrpNotice,
  onAdoptMrp,
}: MrpResultPanelProps) {
  const [viewMode, setViewMode] = useState<"GROUPED" | "FLAT">("GROUPED");
  const [mfrFilter, setMfrFilter] = useState("");
  const [vendorFilter, setVendorFilter] = useState("");
  const [adoptionFilter, setAdoptionFilter] = useState<MrpFilterState["adoptionFilter"]>("ALL");
  const [localSearch, setLocalSearch] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [showBulkSection, setShowBulkSection] = useState(false);

  const todayIso = useMemo(() => kstDate(new Date()), []);
  const orderDate = kstDate(new Date());
  const overdueCount = (latestMrpRun?.lines ?? []).filter(
    (l) => mrpSelected.has(l.id) && !l.adoptedPo && l.needDate !== null && l.needDate < orderDate
  ).length;
  const combinedSearch = [globalSearchQuery, localSearch].filter(Boolean).join(" ").trim();

  const filteredLines = useMemo(
    () =>
      filterMrpLines(
        latestMrpRun?.lines ?? [],
        {
          search: combinedSearch,
          manufacturerId: mfrFilter,
          vendorFilter,
          adoptionFilter,
        },
        vendorPick
      ),
    [latestMrpRun?.lines, combinedSearch, mfrFilter, vendorFilter, adoptionFilter, vendorPick]
  );

  const grouped = useMemo(
    () => groupMrpLinesByOrder(filteredLines, vendorPick),
    [filteredLines, vendorPick]
  );

  const toggleGroupCollapse = (key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectLines = (lines: MrpLineView[], checked: boolean) => {
    const selectableIds = lines.filter((l) => Number(l.suggestedQty) > 0 && !l.adoptedPo).map((l) => l.id);
    setMrpSelected((prev) => {
      const next = new Set(prev);
      for (const id of selectableIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const renderLineRow = (l: MrpLineView) => {
    const selectable = Number(l.suggestedQty) > 0 && !l.adoptedPo;
    const urgency = classifyMrpUrgency(l, todayIso);
    return (
      <tr key={l.id} className={`hover:bg-slate-50/60 ${mrpSelected.has(l.id) ? "bg-violet-50/50" : ""}`}>
        <td className="px-3 py-2">
          <input
            type="checkbox"
            aria-label={`${l.materialItemCode} 발주 전환 선택`}
            disabled={!selectable}
            checked={mrpSelected.has(l.id)}
            onChange={(e) =>
              setMrpSelected((prev) => {
                const next = new Set(prev);
                if (e.target.checked) next.add(l.id);
                else next.delete(l.id);
                return next;
              })
            }
          />
        </td>
        <td className="min-w-[200px] px-3 py-2">
          <div className="font-semibold text-slate-900">{l.materialItemName ?? l.materialItemCode}</div>
          <div className="font-mono text-[11px] text-slate-500">{l.materialItemCode}</div>
        </td>
        <td className="min-w-[170px] px-3 py-2 text-[11px]">
          {l.sources.length === 0 ? (
            <span className="text-slate-400">-</span>
          ) : (
            <div className="space-y-0.5">
              {l.sources.slice(0, 3).map((s, i) => (
                <div key={`${s.orderNo}-${s.finishedItemCode}-${i}`} className="text-slate-700">
                  <span className="font-semibold">{s.finishedItemName ?? s.finishedItemCode}</span>
                  {s.finishedItemSpec ? <span className="text-slate-500"> ({s.finishedItemSpec})</span> : null}
                  <span className="text-slate-500">
                    {" "}
                    · {s.orderNo} {s.orderQty.toLocaleString("ko-KR")}EA
                  </span>
                </div>
              ))}
              {l.sources.length > 3 && <div className="text-slate-400">외 {l.sources.length - 3}건</div>}
            </div>
          )}
        </td>
        <td className="px-3 py-2">{mfrNameById.get(l.manufacturerId) ?? l.manufacturerId}</td>
        <td className="px-3 py-2 text-right">{Number(l.grossOpen).toLocaleString("ko-KR")}</td>
        <td className="px-3 py-2 text-right">{Number(l.projectedStock).toLocaleString("ko-KR")}</td>
        <td className="px-3 py-2 text-right font-semibold text-indigo-700">
          {Number(l.openPurchase).toLocaleString("ko-KR")}
        </td>
        <td className="px-3 py-2 text-right font-mono text-slate-700">
          {Number(l.sejongUsableQty ?? 0).toLocaleString("ko-KR")}
        </td>
        <td className="px-3 py-2 text-right font-mono font-bold text-sky-700">
          {Number(l.transferSuggestedQty ?? 0).toLocaleString("ko-KR")}
        </td>
        <td className="px-3 py-2 text-right font-bold text-violet-700">
          <div>{Number(l.suggestedQty).toLocaleString("ko-KR")}</div>
          {l.excessPlanned && Number(l.excessQty ?? 0) > 0 && (
            <span className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
              과잉 예정 (+{Number(l.excessQty).toLocaleString("ko-KR")})
            </span>
          )}
        </td>
        <td className="px-3 py-2" title={`단계 기준 권장 리드타임 ${urgency.recommendedLeadDays}일`}>
          <span>{l.needDate ?? "-"}</span>
          {l.orderByDate && <span className="ml-1 text-[11px] text-slate-500">({l.orderByDate})</span>}
          {urgency.tier !== "NONE" && (
            <span className={`ml-1.5 rounded px-1.5 py-0.5 text-[10px] font-bold ${urgency.badgeClass}`}>
              {urgency.label}
            </span>
          )}
        </td>
        <td className="px-3 py-2">
          {l.adoptedPo ? (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
              발주 전환됨 · {l.adoptedPo.poNumber}
            </span>
          ) : Number(l.suggestedQty) <= 0 ? (
            <span className="text-[11px] text-slate-500">
              {l.vendorName ? `${l.vendorName} · ` : ""}권고 없음
            </span>
          ) : (
            <select
              value={vendorPick[l.materialItemCode] ?? l.vendorId ?? ""}
              onChange={(e) => setVendorPick((prev) => ({ ...prev, [l.materialItemCode]: e.target.value }))}
              aria-label={`${l.materialItemName ?? l.materialItemCode} 발주 업체`}
              className={`w-36 rounded border bg-white px-1.5 py-0.5 text-[11px] ${
                vendorPick[l.materialItemCode] || l.vendorId
                  ? "border-emerald-300 text-slate-800"
                  : "border-amber-400 bg-amber-50/40 text-amber-900"
              }`}
            >
              <option value="">업체 선택 필요</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          )}
          {selectable && l.defaultUnitPrice == null && (
            <label className="mt-1 flex items-center gap-1 text-[11px] text-amber-900">
              단가
              <input
                type="number"
                min="0"
                step="any"
                value={pricePick[l.materialItemCode] ?? ""}
                onChange={(e) => setPricePick((prev) => ({ ...prev, [l.materialItemCode]: e.target.value }))}
                placeholder="무상은 0"
                aria-label={`${l.materialItemName ?? l.materialItemCode} 단가`}
                className={`w-20 rounded border bg-white px-1.5 py-0.5 text-right ${
                  pricePick[l.materialItemCode] ? "border-emerald-300" : "border-amber-400"
                }`}
              />
              원/{l.purchaseUnit ?? "EA"}
            </label>
          )}
        </td>
      </tr>
    );
  };

  const renderTableHeader = (allLines: MrpLineView[]) => {
    const selectable = allLines.filter((l) => Number(l.suggestedQty) > 0 && !l.adoptedPo);
    const allChecked = selectable.length > 0 && selectable.every((l) => mrpSelected.has(l.id));
    return (
      <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
        <tr>
          <th className="w-8 px-3 py-2">
            <input
              type="checkbox"
              aria-label="발주 권고 전체 선택"
              checked={allChecked}
              onChange={(e) => toggleSelectLines(allLines, e.target.checked)}
            />
          </th>
          <th className="px-3 py-2">자재 품번</th>
          <th className="px-3 py-2">원인 완제품</th>
          <th className="px-3 py-2">납품 제조소</th>
          <th className="px-3 py-2 text-right">잔여 소요</th>
          <th className="px-3 py-2 text-right">제조소 예상재고</th>
          <th className="px-3 py-2 text-right">미입고 사급</th>
          <th className="px-3 py-2 text-right">세종 가용재고</th>
          <th className="px-3 py-2 text-right">이동 권고</th>
          <th className="px-3 py-2 text-right">신규 발주 권고</th>
          <th className="px-3 py-2">필요일 / 발주마감</th>
          <th className="px-3 py-2">발주 업체 / 전환</th>
        </tr>
      </thead>
    );
  };

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
      {/* Header + View Toggle + Adopt CTA */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Boxes className="h-4 w-4 text-indigo-600" />
          <h4 className="text-xs font-bold text-slate-700">최근 MRP 네팅 결과</h4>
          {grouped.totalActionable > 0 && (
            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
              전체 전환율 {grouped.totalAdopted}/{grouped.totalActionable}건 ({grouped.overallConversionPct}%)
            </span>
          )}
          <div className="ml-1 inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setViewMode("GROUPED")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-semibold ${
                viewMode === "GROUPED" ? "bg-white text-indigo-700 shadow-2xs" : "text-slate-600"
              }`}
            >
              <Layers className="h-3 w-3" />
              발주 건별 그룹
            </button>
            <button
              type="button"
              onClick={() => setViewMode("FLAT")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-semibold ${
                viewMode === "FLAT" ? "bg-white text-indigo-700 shadow-2xs" : "text-slate-600"
              }`}
            >
              <List className="h-3 w-3" />
              자재 합산 평면
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {latestMrpRun && (
            <span className="font-mono text-[11px] text-slate-500">
              실행: {kstDateTime(latestMrpRun.runAt)} ({latestMrpRun.runBy}) · hash{" "}
              {latestMrpRun.resultHash.slice(0, 10)}
            </span>
          )}
          {mrpSelected.size > 0 && (
            <label className="flex items-center gap-1 text-[11px] text-slate-600">
              납기요청일
              <input
                type="date"
                min={orderDate}
                value={deliveryDate}
                onChange={(e) => setDeliveryDate(e.target.value)}
                className={`rounded border bg-white px-1.5 py-1 text-[11px] ${
                  overdueCount > 0 && !deliveryDate ? "border-amber-400" : "border-slate-300"
                }`}
              />
              <span className={overdueCount > 0 && !deliveryDate ? "font-semibold text-amber-900" : "text-slate-500"}>
                {overdueCount > 0 ? `필요일이 지난 자재 ${overdueCount}건 — 입력 필수` : "비우면 필요일 사용"}
              </span>
            </label>
          )}
          <button
            type="button"
            disabled={loading || mrpSelected.size === 0}
            onClick={onAdoptMrp}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
          >
            <ShoppingCart className="h-3.5 w-3.5" />
            선택 {mrpSelected.size}건 → 부자재 발주 생성 + ECOUNT 발주서 다운로드
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2 text-xs">
        <input
          type="text"
          value={localSearch}
          onChange={(e) => setLocalSearch(e.target.value)}
          placeholder="주문번호 · 자재품번 · 품명 검색"
          className="w-52 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs"
        />
        <select
          value={mfrFilter}
          onChange={(e) => setMfrFilter(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
        >
          <option value="">제조소: 전체</option>
          {manufacturers.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <select
          value={vendorFilter}
          onChange={(e) => setVendorFilter(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
        >
          <option value="">부자재 업체: 전체</option>
          <option value="__UNASSIGNED__">업체 미지정만</option>
          {vendors.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
        <select
          value={adoptionFilter}
          onChange={(e) => setAdoptionFilter(e.target.value as MrpFilterState["adoptionFilter"])}
          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
        >
          <option value="ALL">전환 상태: 전체</option>
          <option value="PENDING">미전환 (발주 필요)</option>
          <option value="ADOPTED">전환 완료</option>
          <option value="NO_SUGGESTION">권고 없음</option>
        </select>
        {(localSearch || mfrFilter || vendorFilter || adoptionFilter !== "ALL") && (
          <button
            type="button"
            onClick={() => {
              setLocalSearch("");
              setMfrFilter("");
              setVendorFilter("");
              setAdoptionFilter("ALL");
            }}
            className="text-[11px] font-medium text-indigo-600 hover:underline"
          >
            필터 초기화
          </button>
        )}
      </div>

      {mrpNotice && (
        <div
          className={`border-b px-4 py-2 text-xs font-medium ${
            mrpNotice.type === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-900"
          }`}
        >
          {mrpNotice.text}
        </div>
      )}

      {draftLineCount > 0 && (
        <div className="flex items-center gap-2 border-b border-amber-100 bg-amber-50 px-4 py-2 text-[11px] text-amber-900">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          초안(DRAFT) 라인 {draftLineCount}건은 MRP에 들어가지 않습니다. 라인을 확정하면 MRP가 자동 계산됩니다.
        </div>
      )}

      {/* Top Warning Banner for Unassigned Vendor Sub-materials (excluding Bulk Content) */}
      {grouped.unassignedVendorLines.length > 0 && (
        <div className="border-b border-amber-200 bg-amber-50/70 px-4 py-2.5 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-amber-900">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            업체 미지정 사급 부자재 {grouped.unassignedVendorLines.length}건 — 아래에서 발주 업체를 바로 지정한 뒤 전환하세요.
          </div>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {grouped.unassignedVendorLines.slice(0, 8).map((l) => (
              <div
                key={`unassigned-${l.id}`}
                className="inline-flex items-center gap-1.5 rounded border border-amber-300 bg-white px-2 py-1 text-[11px]"
              >
                <span className="font-mono font-semibold text-slate-800">{l.materialItemCode}</span>
                <span className="text-slate-600">{l.materialItemName ?? ""}</span>
                <select
                  value={vendorPick[l.materialItemCode] ?? ""}
                  onChange={(e) => setVendorPick((prev) => ({ ...prev, [l.materialItemCode]: e.target.value }))}
                  className="rounded border border-amber-300 bg-amber-50/40 px-1 py-0.5 text-[11px]"
                >
                  <option value="">업체 지정</option>
                  {vendors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Main MRP Content: Grouped or Flat */}
      {!latestMrpRun || filteredLines.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-slate-400">
          {combinedSearch || mfrFilter || vendorFilter || adoptionFilter !== "ALL"
            ? "검색·필터 조건에 맞는 MRP 자재가 없습니다."
            : '실행된 MRP 결과가 없습니다. 생산발주 라인을 확정한 뒤 "MRP 소요량 네팅 실행"을 누르세요.'}
        </div>
      ) : viewMode === "FLAT" ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            {renderTableHeader(filteredLines)}
            <tbody className="divide-y divide-slate-100">{filteredLines.map(renderLineRow)}</tbody>
          </table>
        </div>
      ) : (
        <div className="divide-y divide-slate-200">
          {grouped.orderGroups.map((grp) => {
            const isCollapsed = collapsedGroups.has(grp.groupKey);
            const selectableInGrp = grp.lines.filter((l) => Number(l.suggestedQty) > 0 && !l.adoptedPo);
            const grpAllChecked =
              selectableInGrp.length > 0 && selectableInGrp.every((l) => mrpSelected.has(l.id));
            return (
              <div key={grp.groupKey}>
                {/* Group Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/90 px-4 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`${grp.orderNo} 그룹 전체 선택`}
                      disabled={selectableInGrp.length === 0}
                      checked={grpAllChecked}
                      onChange={(e) => toggleSelectLines(grp.lines, e.target.checked)}
                    />
                    <button
                      type="button"
                      onClick={() => toggleGroupCollapse(grp.groupKey)}
                      className="inline-flex items-center gap-1 font-bold text-slate-900 hover:text-indigo-700"
                    >
                      {isCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                      <span className={grp.isShared ? "text-indigo-700" : "font-mono"}>{grp.orderNo}</span>
                    </button>
                    {grp.allCompleted && (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                        생산완료
                      </span>
                    )}
                    <span className="text-[11px] text-slate-500">{grp.finishedSummary}</span>
                    <span className="rounded bg-white px-1.5 py-0.5 text-[11px] text-slate-600 ring-1 ring-slate-200">
                      자재 {grp.lines.length}행 · 신규발주 {grp.pendingCount}건
                      {grp.transferCount > 0 ? ` · 이동 ${grp.transferCount}건` : ""}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {grp.actionableCount > 0 && (
                      <div className="flex items-center gap-1.5">
                        <div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-200">
                          <div
                            className="h-full bg-emerald-500"
                            style={{ width: `${grp.conversionPct}%` }}
                          />
                        </div>
                        <span className="text-[11px] font-semibold text-slate-700">
                          전환 {grp.adoptedCount}/{grp.actionableCount} ({grp.conversionPct}%)
                        </span>
                      </div>
                    )}
                    {selectableInGrp.length > 0 && (
                      <button
                        type="button"
                        onClick={() => toggleSelectLines(grp.lines, !grpAllChecked)}
                        className="rounded border border-violet-200 bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-700 hover:bg-violet-100"
                      >
                        {grpAllChecked ? "그룹 선택 해제" : `미전환 ${selectableInGrp.length}건 선택`}
                      </button>
                    )}
                  </div>
                </div>
                {!isCollapsed && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      {renderTableHeader(grp.lines)}
                      <tbody className="divide-y divide-slate-100">{grp.lines.map(renderLineRow)}</tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}

          {/* Separated Bulk Content (Manufacturer Turnkey) Section */}
          {grouped.bulkLines.length > 0 && (
            <div className="bg-slate-50/40">
              <button
                type="button"
                onClick={() => setShowBulkSection((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-2 text-left text-xs font-semibold text-slate-600 hover:bg-slate-100/60"
              >
                <span className="inline-flex items-center gap-1.5">
                  {showBulkSection ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  제조소 조달(벌크·내용물) {grouped.bulkLines.length}행 — 사급 부자재 발주 제외 대상
                </span>
                <span className="text-[11px] font-normal text-slate-400">
                  {showBulkSection ? "접기" : "펼쳐서 보기"}
                </span>
              </button>
              {showBulkSection && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    {renderTableHeader(grouped.bulkLines)}
                    <tbody className="divide-y divide-slate-100">{grouped.bulkLines.map(renderLineRow)}</tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
