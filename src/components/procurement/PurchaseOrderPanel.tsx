"use client";

import React, { useMemo, useState } from "react";
import { Download, Plus, Trash2 } from "lucide-react";
import { ExcelPoImportPanel } from "./ExcelPoImportPanel";
import type {
  ProcurementMasterItem,
  ProcurementVendor,
  PurchaseOrderView,
} from "./types";
import { kstDate } from "@/modules/m7/shared/time";

interface DraftLine {
  itemId: string;
  itemName: string;
  spec: string;
  unit: string;
  orderQty: string;
  unitPrice: string;
  taxType: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
  deliveryLocation: string;
  isConsigned: boolean;
}

const DELIVERY_PRESETS = [
  "코스메카코리아(주)",
  "한국콜마(주)",
  "오송 물류창고",
  "씨엔엠테크",
];

function todayYmd(): string {
  return kstDate(new Date());
}

function addDaysYmd(baseYmd: string, days: number): string {
  const d = new Date(`${baseYmd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function PurchaseOrderPanel({
  vendors,
  items,
  orders,
  yearMonth,
  onCreated,
  onNotify,
}: {
  vendors: ProcurementVendor[];
  items: ProcurementMasterItem[];
  orders: PurchaseOrderView[];
  yearMonth: string;
  onCreated: () => Promise<void>;
  onNotify: (msg: { type: "ok" | "err"; text: string }) => void;
}) {
  const defaultOrderDate = todayYmd();
  const [poNumber, setPoNumber] = useState(
    `PO-${yearMonth.replace("-", "")}-${String(orders.length + 1).padStart(3, "0")}`
  );
  const [vendorId, setVendorId] = useState("");
  const [orderDate, setOrderDate] = useState(defaultOrderDate);
  const [requestedDeliveryDate, setRequestedDeliveryDate] = useState(
    addDaysYmd(defaultOrderDate, 14)
  );
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([
    {
      itemId: "",
      itemName: "",
      spec: "",
      unit: "ea",
      orderQty: "",
      unitPrice: "",
      taxType: "TAXABLE",
      deliveryLocation: "다이아제약",
      isConsigned: true,
    },
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [exporting, setExporting] = useState(false);

  const selectedVendor = useMemo(
    () => vendors.find((v) => v.id === vendorId) ?? null,
    [vendors, vendorId]
  );

  const ecountReadiness = useMemo(() => {
    const itemById = new Map(items.map((i) => [i.id, i]));
    const monthOrders = orders.filter(
      (o) =>
        o.orderDate.startsWith(`${yearMonth}-`) ||
        (o.requestedDeliveryDate?.startsWith(`${yearMonth}-`) ?? false)
    );
    const targetOrders = monthOrders.length > 0 ? monthOrders : orders;
    let totalLines = 0;
    let missingCodeLines = 0;
    for (const o of targetOrders) {
      for (const l of o.lines) {
        totalLines += 1;
        const matched = l.itemId ? itemById.get(l.itemId) : null;
        if (!matched?.ecountItemCode) missingCodeLines += 1;
      }
    }
    return {
      orderCount: targetOrders.length,
      targetPoIds: targetOrders.map((o) => o.id),
      isFallbackAll: monthOrders.length === 0 && orders.length > 0,
      totalLines,
      missingCodeLines,
    };
  }, [orders, items, yearMonth]);

  const vendorItems = useMemo(() => {
    if (!vendorId) return items;
    const matched = items.filter((i) => i.vendorId === vendorId);
    return matched.length > 0 ? matched : items;
  }, [items, vendorId]);

  function updateLine(idx: number, patch: Partial<DraftLine>) {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  }

  function handleSelectItem(idx: number, itemId: string) {
    const found = items.find((i) => i.id === itemId);
    if (!found) {
      updateLine(idx, { itemId: "" });
      return;
    }
    updateLine(idx, {
      itemId: found.id,
      itemName: found.name,
      spec: found.spec ?? "",
      unit: found.unit || "ea",
      unitPrice: found.defaultUnitPrice != null ? String(found.defaultUnitPrice) : "",
      taxType: selectedVendor?.taxType ?? "TAXABLE",
    });
  }

  function addLine() {
    const lastLoc = lines[lines.length - 1]?.deliveryLocation || "다이아제약";
    const lastConsigned = lines[lines.length - 1]?.isConsigned ?? true;
    setLines((prev) => [
      ...prev,
      {
        itemId: "",
        itemName: "",
        spec: "",
        unit: "ea",
        orderQty: "",
        unitPrice: "",
        taxType: selectedVendor?.taxType ?? "TAXABLE",
        deliveryLocation: lastLoc,
        isConsigned: lastConsigned,
      },
    ]);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!vendorId) {
      onNotify({ type: "err", text: "발주 업체를 선택해 주세요." });
      return;
    }
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l.itemName.trim()) {
        onNotify({ type: "err", text: `${i + 1}번째 행의 품목명을 입력해 주세요.` });
        return;
      }
      if (!l.deliveryLocation.trim()) {
        onNotify({ type: "err", text: `${i + 1}번째 행의 납품처는 필수입니다.` });
        return;
      }
      if (!Number(l.orderQty) || Number(l.orderQty) <= 0) {
        onNotify({ type: "err", text: `${i + 1}번째 행의 발주수량은 0보다 커야 합니다.` });
        return;
      }
    }

    setSubmitting(true);
    try {
      const poTrim = poNumber.trim();
      const res = await fetch("/api/procurement/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          poNumber: poTrim,
          vendorId,
          orderDate,
          requestedDeliveryDate: requestedDeliveryDate || null,
          deliveryLocation: lines[0].deliveryLocation.trim(),
          note: note.trim() || null,
          lines: lines.map((l, idx) => ({
            lineCode: `${poTrim}-L${String(idx + 1).padStart(2, "0")}`,
            itemId: l.itemId || null,
            itemName: l.itemName.trim(),
            spec: l.spec.trim() || null,
            unit: l.unit.trim() || "ea",
            orderQty: Number(l.orderQty),
            unitPrice: Number(l.unitPrice || 0),
            taxType: l.taxType,
            paymentType: Number(l.unitPrice || 0) === 0 ? "FREE" : "PAID",
            deliveryLocation: l.deliveryLocation.trim(),
            isConsigned: l.isConsigned,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ type: "err", text: data.error || "발주 등록 실패" });
        return;
      }
      onNotify({
        type: "ok",
        text: `발주서 ${data.order.poNumber} (${data.order.lines.length}행) 등록 완료`,
      });
      setPoNumber(
        `PO-${yearMonth.replace("-", "")}-${String(orders.length + 2).padStart(3, "0")}`
      );
      setNote("");
      setLines([
        {
          itemId: "",
          itemName: "",
          spec: "",
          unit: "ea",
          orderQty: "",
          unitPrice: "",
          taxType: selectedVendor?.taxType ?? "TAXABLE",
          deliveryLocation: lines[0].deliveryLocation,
          isConsigned: lines[0].isConsigned,
        },
      ]);
      await onCreated();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExportEcountPo(poIds?: string[]) {
    setExporting(true);
    try {
      const res = await fetch("/api/procurement/ecount-export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          docType: "PURCHASE_ORDER",
          yearMonth,
          ...(poIds ? { poIds } : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        onNotify({ type: "err", text: err.error || "ECOUNT 발주서 엑셀 생성 실패" });
        return;
      }
      const warnHeader = res.headers.get("X-Duplicate-Warnings");
      const dupWarnings: string[] = warnHeader ? JSON.parse(decodeURIComponent(warnHeader)) : [];
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ECOUNT_발주서입력_${yearMonth}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);

      if (dupWarnings.length > 0) {
        onNotify({
          type: "ok",
          text: `ECOUNT 발주서(23열) 다운로드 완료 (중복 생성 경고 ${dupWarnings.length}건 포함)`,
        });
      } else {
        onNotify({ type: "ok", text: "ECOUNT 발주서(23열) 엑셀 다운로드 완료" });
      }
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Excel Auto-Mapping Upload */}
      <ExcelPoImportPanel
        vendors={vendors}
        onCommitted={onCreated}
        onNotify={onNotify}
      />

      {/* Create PO Form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">신규 부자재 발주 입력</h3>
            <p className="text-xs text-slate-500">
              납품처와 사급 여부(분기 사급재고 실사 대비)는 발주 라인별 필수 항목입니다.
            </p>
          </div>
          <div className="flex flex-col items-end gap-1">
            <button
              type="button"
              disabled={exporting || ecountReadiness.orderCount === 0}
              onClick={() =>
                handleExportEcountPo(
                  ecountReadiness.isFallbackAll ? ecountReadiness.targetPoIds : undefined
                )
              }
              title={
                ecountReadiness.orderCount === 0
                  ? `${yearMonth} 기준 ECOUNT 발주서 업로드 대상이 없습니다.`
                  : ecountReadiness.missingCodeLines > 0
                  ? `주의: ${ecountReadiness.missingCodeLines}/${ecountReadiness.totalLines}행에 ECOUNT 품목코드가 미매핑되어 생성 시 차단될 수 있습니다.`
                  : `${yearMonth} 발주 ${ecountReadiness.orderCount}건(${ecountReadiness.totalLines}행) ECOUNT 23열 엑셀 다운로드`
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              ECOUNT 발주서(23열) 다운로드 ({ecountReadiness.orderCount}건)
            </button>
            {ecountReadiness.orderCount > 0 && ecountReadiness.missingCodeLines > 0 && (
              <span className="text-[11px] font-medium text-amber-700">
                품목코드 미매핑 {ecountReadiness.missingCodeLines}/{ecountReadiness.totalLines}행 (코드 매핑 후 생성 가능)
              </span>
            )}
          </div>
        </div>

        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">발주번호 *</label>
            <input
              type="text"
              required
              value={poNumber}
              onChange={(e) => setPoNumber(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">부자재 업체 *</label>
            <select
              required
              value={vendorId}
              onChange={(e) => setVendorId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            >
              <option value="">업체 선택...</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.businessRegNo})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">발주일 *</label>
            <input
              type="date"
              required
              value={orderDate}
              onChange={(e) => setOrderDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              납기 요청일 (미납 +14일 기준) *
            </label>
            <input
              type="date"
              required
              value={requestedDeliveryDate}
              onChange={(e) => setRequestedDeliveryDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">비고</label>
            <input
              type="text"
              placeholder="생산 배치 / 특이사항"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>
        </div>

        <datalist id="delivery-location-presets">
          {DELIVERY_PRESETS.map((loc) => (
            <option key={loc} value={loc} />
          ))}
        </datalist>

        {/* Line Items */}
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 font-semibold text-slate-600">
              <tr>
                <th className="px-2 py-2 text-left">품목 마스터 선택</th>
                <th className="px-2 py-2 text-left">품목명 *</th>
                <th className="px-2 py-2 text-left">납품처 (필수) *</th>
                <th className="px-2 py-2 text-center">사급 여부 *</th>
                <th className="px-2 py-2 text-right">발주수량 *</th>
                <th className="px-2 py-2 text-center">단위</th>
                <th className="px-2 py-2 text-right">단가</th>
                <th className="px-2 py-2 text-center">과세</th>
                <th className="px-2 py-2 text-center">삭제</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lines.map((line, idx) => (
                <tr key={idx}>
                  <td className="px-2 py-2">
                    <select
                      value={line.itemId}
                      onChange={(e) => handleSelectItem(idx, e.target.value)}
                      className="w-40 rounded border border-slate-300 px-2 py-1 text-xs"
                    >
                      <option value="">직접 입력 / 선택</option>
                      {vendorItems.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2 py-2">
                    <input
                      type="text"
                      required
                      placeholder="품목명"
                      value={line.itemName}
                      onChange={(e) => updateLine(idx, { itemName: e.target.value })}
                      className="w-44 rounded border border-slate-300 px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="px-2 py-2">
                    <input
                      type="text"
                      required
                      list="delivery-location-presets"
                      placeholder="제조소/창고명"
                      value={line.deliveryLocation}
                      onChange={(e) => updateLine(idx, { deliveryLocation: e.target.value })}
                      className="w-36 rounded border border-indigo-300 bg-indigo-50/30 px-2 py-1 text-xs font-medium"
                    />
                  </td>
                  <td className="px-2 py-2 text-center">
                    <select
                      value={line.isConsigned ? "Y" : "N"}
                      onChange={(e) =>
                        updateLine(idx, { isConsigned: e.target.value === "Y" })
                      }
                      className={`rounded border px-2 py-1 text-xs font-semibold ${
                        line.isConsigned
                          ? "border-amber-300 bg-amber-50 text-amber-800"
                          : "border-slate-300 bg-white text-slate-700"
                      }`}
                    >
                      <option value="Y">사급 (Y)</option>
                      <option value="N">일반 (N)</option>
                    </select>
                  </td>
                  <td className="px-2 py-2">
                    <input
                      type="number"
                      step="any"
                      min="0.001"
                      required
                      placeholder="0"
                      value={line.orderQty}
                      onChange={(e) => updateLine(idx, { orderQty: e.target.value })}
                      className="w-24 rounded border border-slate-300 px-2 py-1 text-right text-xs"
                    />
                  </td>
                  <td className="px-2 py-2">
                    <input
                      type="text"
                      value={line.unit}
                      onChange={(e) => updateLine(idx, { unit: e.target.value })}
                      className="w-14 rounded border border-slate-300 px-2 py-1 text-center text-xs"
                    />
                  </td>
                  <td className="px-2 py-2">
                    <input
                      type="number"
                      step="any"
                      min="0"
                      placeholder="0"
                      value={line.unitPrice}
                      onChange={(e) => updateLine(idx, { unitPrice: e.target.value })}
                      className="w-24 rounded border border-slate-300 px-2 py-1 text-right text-xs"
                    />
                  </td>
                  <td className="px-2 py-2 text-center">
                    <select
                      value={line.taxType}
                      onChange={(e) =>
                        updateLine(idx, {
                          taxType: e.target.value as "TAXABLE" | "ZERO_RATED" | "EXEMPT",
                        })
                      }
                      className="rounded border border-slate-300 px-1.5 py-1 text-xs"
                    >
                      <option value="TAXABLE">과세</option>
                      <option value="ZERO_RATED">영세</option>
                      <option value="EXEMPT">면세</option>
                    </select>
                  </td>
                  <td className="px-2 py-2 text-center">
                    <button
                      type="button"
                      disabled={lines.length === 1}
                      onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-slate-400 hover:text-rose-600 disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-3 flex items-center justify-between">
          <button
            type="button"
            onClick={addLine}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Plus className="h-3.5 w-3.5" />
            품목 행 추가
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {submitting ? "등록 중..." : "발주서 저장"}
          </button>
        </div>
      </form>

      {/* PO Register Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <h3 className="text-sm font-bold text-slate-900">
            발주 대장 ({orders.length}건 · 총 {orders.reduce((s, o) => s + o.lines.length, 0)}행)
          </h3>
          <span className="text-xs text-slate-500">
            입고 확정은 업체 마감확인서 회신 수량으로 자동 반영됩니다.
          </span>
        </div>
        <table className="min-w-full divide-y divide-slate-200 text-xs">
          <thead className="bg-slate-50 font-semibold text-slate-600">
            <tr>
              <th className="px-3 py-2.5 text-left">발주번호</th>
              <th className="px-3 py-2.5 text-left">업체</th>
              <th className="px-3 py-2.5 text-left">품목명</th>
              <th className="px-3 py-2.5 text-left">납품처</th>
              <th className="px-3 py-2.5 text-center">사급</th>
              <th className="px-3 py-2.5 text-center">요청일</th>
              <th className="px-3 py-2.5 text-right">발주수량</th>
              <th className="px-3 py-2.5 text-right">회신확정</th>
              <th className="px-3 py-2.5 text-right">잔량</th>
              <th className="px-3 py-2.5 text-center">상태</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {orders.length === 0 ? (
              <tr>
                <td colSpan={10} className="px-4 py-10 text-center text-slate-400">
                  등록된 발주서가 없습니다. 위 폼에서 신규 발주를 입력해 주세요.
                </td>
              </tr>
            ) : (
              orders.flatMap((order) =>
                order.lines.map((line) => (
                  <tr key={line.id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2 font-mono font-medium text-indigo-700">
                      {order.poNumber}
                    </td>
                    <td className="px-3 py-2 font-medium text-slate-900">{order.vendor.name}</td>
                    <td className="px-3 py-2 text-slate-800">{line.itemName}</td>
                    <td className="px-3 py-2 text-slate-700">
                      {line.deliveryLocation || order.deliveryLocation || "-"}
                    </td>
                    <td className="px-3 py-2 text-center">
                      {line.isConsigned ? (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                          사급
                        </span>
                      ) : (
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                          일반
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-center font-mono text-slate-600">
                      {order.requestedDeliveryDate || order.orderDate}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {Number(line.orderQty).toLocaleString()} {line.unit}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-emerald-700">
                      {Number(line.receivedNetQty).toLocaleString()}
                    </td>
                    <td
                      className={`px-3 py-2 text-right font-mono font-semibold ${
                        line.remainingQty > 0 ? "text-amber-700" : "text-slate-400"
                      }`}
                    >
                      {Number(line.remainingQty).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 text-center">
                      {(() => {
                        const lineStatus =
                          order.status === "CANCELLED"
                            ? { label: "취소됨", cls: "bg-slate-200 text-slate-500" }
                            : Number(line.remainingQty) <= 0
                            ? { label: "입고완료", cls: "bg-emerald-50 text-emerald-700" }
                            : Number(line.receivedNetQty) > 0
                            ? { label: "부분입고", cls: "bg-amber-50 text-amber-700" }
                            : { label: "발주확정", cls: "bg-slate-100 text-slate-700" };
                        return (
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${lineStatus.cls}`}
                          >
                            {lineStatus.label}
                          </span>
                        );
                      })()}
                    </td>
                  </tr>
                ))
              )
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
