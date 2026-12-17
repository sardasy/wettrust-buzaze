"use client";

import React, { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Upload, X } from "lucide-react";
import type { ProcurementVendor } from "./types";

interface PreviewRow {
  sheetName?: string;
  rowNumber: number;
  closingTag: string | null;
  orderDate: string;
  orderYearMonth: string;
  requestedDeliveryDate: string | null;
  requestedDeliveryRaw: string | null;
  vendorNameRaw: string;
  vendorId: string | null;
  matchedVendorName: string | null;
  itemNameRaw: string;
  itemCodeRaw: string | null;
  itemId: string | null;
  standardItemName: string | null;
  spec: string | null;
  unit: string;
  orderQty: number;
  unitPrice: number;
  taxType: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
  paymentType: "PAID" | "FREE";
  deliveryLocation: string;
  deliveryLocationInferred: boolean;
  isConsigned: boolean;
  note: string | null;
  warnings: string[];
  selected: boolean;
}

interface PreviewPayload {
  fileName: string;
  sheetName: string;
  headerRowNumber: number;
  availableMonths: string[];
  unmatchedVendors: string[];
  summary: {
    totalRows: number;
    matchedVendorRows: number;
    matchedItemRows: number;
    warningRows: number;
    skippedRows: number;
  };
  skipped: { rowNumber: number; reason: string; rawSummary: string }[];
}

export function ExcelPoImportPanel({
  vendors,
  onCommitted,
  onNotify,
}: {
  vendors: ProcurementVendor[];
  onCommitted: () => Promise<void>;
  onNotify: (msg: { type: "ok" | "err"; text: string }) => void;
}) {
  const [defaultLocation, setDefaultLocation] = useState("코스메카코리아(주)");
  const [meta, setMeta] = useState<PreviewPayload | null>(null);
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [monthFilter, setMonthFilter] = useState<string>("ALL");
  const [autoCreateVendors, setAutoCreateVendors] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [committing, setCommitting] = useState(false);

  const visibleRows = useMemo(
    () =>
      monthFilter === "ALL"
        ? rows
        : rows.filter((r) => r.orderYearMonth === monthFilter),
    [rows, monthFilter]
  );

  const selectedVisibleRows = useMemo(
    () => visibleRows.filter((r) => r.selected),
    [visibleRows]
  );

  async function handleFileSelect(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("defaultDeliveryLocation", defaultLocation);
      const res = await fetch("/api/procurement/orders/import-excel", {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ type: "err", text: data.error || "발주 엑셀 분석 실패" });
        return;
      }

      const preview = data.preview;
      setMeta({
        fileName: data.fileName,
        sheetName: preview.sheetName,
        headerRowNumber: preview.headerRowNumber,
        availableMonths: preview.availableMonths ?? [],
        unmatchedVendors: preview.unmatchedVendors ?? [],
        summary: preview.summary,
        skipped: preview.skipped ?? [],
      });
      setRows(
        (preview.rows ?? []).map((r: Omit<PreviewRow, "selected">) => ({
          ...r,
          selected: true,
        }))
      );
      // Default to latest month if workbook has > 40 rows across multiple months, else ALL
      if (preview.availableMonths?.length > 1 && preview.rows?.length > 40) {
        setMonthFilter(preview.availableMonths[0]);
      } else {
        setMonthFilter("ALL");
      }
      onNotify({
        type: "ok",
        text: `${data.fileName} 자동 치환 완료: ${preview.summary.totalRows}행 추출 (제외 ${preview.summary.skippedRows}행). 미리보기 확인 후 일괄 등록해 주세요.`,
      });
    } finally {
      setUploading(false);
    }
  }

  function updateRow(rowNumber: number, patch: Partial<PreviewRow>) {
    setRows((prev) =>
      prev.map((r) => (r.rowNumber === rowNumber ? { ...r, ...patch } : r))
    );
  }

  function toggleAllVisible(checked: boolean) {
    const visibleSet = new Set(visibleRows.map((r) => r.rowNumber));
    setRows((prev) =>
      prev.map((r) => (visibleSet.has(r.rowNumber) ? { ...r, selected: checked } : r))
    );
  }

  function applyBulkDeliveryLocation() {
    const loc = defaultLocation.trim();
    if (!loc) return;
    const visibleSet = new Set(visibleRows.map((r) => r.rowNumber));
    setRows((prev) =>
      prev.map((r) =>
        visibleSet.has(r.rowNumber) && !r.deliveryLocationInferred
          ? { ...r, deliveryLocation: loc }
          : r
      )
    );
  }

  async function handleCommit() {
    if (selectedVisibleRows.length === 0) {
      onNotify({ type: "err", text: "등록할 발주 행을 1건 이상 선택해 주세요." });
      return;
    }
    setCommitting(true);
    try {
      const res = await fetch("/api/procurement/orders/import-excel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "commit",
          autoCreateMissingVendors: autoCreateVendors,
          rows: selectedVisibleRows.map((r) => ({
            orderDate: r.orderDate,
            requestedDeliveryDate: r.requestedDeliveryDate,
            vendorId: r.vendorId,
            vendorNameRaw: r.vendorNameRaw,
            itemId: r.itemId,
            itemName: r.standardItemName || r.itemNameRaw,
            spec: r.spec,
            unit: r.unit,
            orderQty: Number(r.orderQty),
            unitPrice: Number(r.unitPrice),
            taxType: r.taxType,
            paymentType: r.paymentType,
            deliveryLocation: r.deliveryLocation.trim() || defaultLocation,
            isConsigned: r.isConsigned,
            sourceSheetName: r.sheetName ?? meta?.sheetName ?? null,
            sourceRowNumber: r.rowNumber,
            sourceClosingTag: r.closingTag,
            note: r.note,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify({ type: "err", text: data.error || "발주 일괄 등록 실패" });
        return;
      }
      const vendorMsg =
        data.autoCreatedVendors?.length > 0
          ? ` (신규 업체 자동 등록: ${data.autoCreatedVendors.join(", ")})`
          : "";
      onNotify({
        type: "ok",
        text: `엑셀 자동 치환 등록 완료: 발주서 ${data.createdOrderCount}건 (${data.createdLineCount}행)${vendorMsg}`,
      });
      setMeta(null);
      setRows([]);
      await onCommitted();
    } finally {
      setCommitting(false);
    }
  }

  return (
    <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <FileSpreadsheet className="mt-0.5 h-5 w-5 text-indigo-600" />
          <div>
            <h3 className="text-sm font-bold text-indigo-950">
              부자재 발주 엑셀 업로드 → 항목 자동 치환
            </h3>
            <p className="text-xs text-slate-600">
              기존 누적 발주 엑셀(.xlsx)을 올리면 일자·요청일·업체·품목·수량·단가·사급 여부·납품처를 자동 매핑해 미리보기 후 일괄 등록합니다.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={defaultLocation}
            onChange={(e) => setDefaultLocation(e.target.value)}
            placeholder="기본 납품처"
            className="w-40 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-xs"
            title="엑셀에서 납품처가 추론되지 않는 행에 적용할 기본 납품처"
          />
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
            <Upload className="h-3.5 w-3.5" />
            <span>{uploading ? "분석 중..." : "발주 엑셀 업로드 (.xlsx)"}</span>
            <input
              type="file"
              accept=".xlsx"
              className="hidden"
              disabled={uploading}
              onChange={(e) => {
                handleFileSelect(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      </div>

      {/* Preview Area */}
      {meta && (
        <div className="mt-4 space-y-3 rounded-xl border border-indigo-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-bold text-slate-900">{meta.fileName}</span>
              <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-600">
                시트: {meta.sheetName} (헤더 {meta.headerRowNumber}행)
              </span>
              <span className="rounded bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700">
                추출 {meta.summary.totalRows}행
              </span>
              <span className="rounded bg-emerald-50 px-2 py-0.5 text-emerald-700">
                업체 매칭 {meta.summary.matchedVendorRows} · 품목 매칭 {meta.summary.matchedItemRows}
              </span>
              {meta.summary.warningRows > 0 && (
                <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">
                  확인 필요 {meta.summary.warningRows}행
                </span>
              )}
              {meta.summary.skippedRows > 0 && (
                <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-500">
                  제외(취소·빈행) {meta.summary.skippedRows}행
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setMeta(null);
                setRows([]);
              }}
              className="text-slate-400 hover:text-slate-700"
              title="미리보기 닫기"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Month Filter & Options */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-y border-slate-100 py-2">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="font-semibold text-slate-600">발주월 필터:</span>
              <button
                type="button"
                onClick={() => setMonthFilter("ALL")}
                className={`rounded-full px-2.5 py-0.5 font-medium ${
                  monthFilter === "ALL"
                    ? "bg-indigo-600 text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                전체 ({rows.length})
              </button>
              {meta.availableMonths.map((ym) => {
                const cnt = rows.filter((r) => r.orderYearMonth === ym).length;
                return (
                  <button
                    key={ym}
                    type="button"
                    onClick={() => setMonthFilter(ym)}
                    className={`rounded-full px-2.5 py-0.5 font-medium ${
                      monthFilter === ym
                        ? "bg-indigo-600 text-white"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    {ym} ({cnt})
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <button
                type="button"
                onClick={applyBulkDeliveryLocation}
                className="rounded border border-slate-300 px-2 py-1 text-slate-700 hover:bg-slate-50"
              >
                미지정 행에 기본 납품처 일괄 적용
              </button>
              <label className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={autoCreateVendors}
                  onChange={(e) => setAutoCreateVendors(e.target.checked)}
                  className="rounded border-slate-300"
                />
                미등록 업체 자동 등록
                {meta.unmatchedVendors.length > 0 && (
                  <span className="text-amber-700">
                    ({meta.unmatchedVendors.join(", ")})
                  </span>
                )}
              </label>
            </div>
          </div>

          {/* Editable Preview Table */}
          <div className="max-h-96 overflow-auto rounded-lg border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="sticky top-0 bg-slate-50 font-semibold text-slate-600">
                <tr>
                  <th className="px-2 py-2 text-center">
                    <input
                      type="checkbox"
                      checked={
                        visibleRows.length > 0 &&
                        visibleRows.every((r) => r.selected)
                      }
                      onChange={(e) => toggleAllVisible(e.target.checked)}
                    />
                  </th>
                  <th className="px-2 py-2 text-center">행</th>
                  <th className="px-2 py-2 text-center">발주일 / 요청일</th>
                  <th className="px-2 py-2 text-left">업체 치환</th>
                  <th className="px-2 py-2 text-left">품목 치환</th>
                  <th className="px-2 py-2 text-left">납품처 *</th>
                  <th className="px-2 py-2 text-center">사급 *</th>
                  <th className="px-2 py-2 text-right">수량</th>
                  <th className="px-2 py-2 text-right">단가</th>
                  <th className="px-2 py-2 text-left">자동 검사</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleRows.map((row) => (
                  <tr
                    key={row.rowNumber}
                    className={row.selected ? "bg-white" : "bg-slate-50 opacity-50"}
                  >
                    <td className="px-2 py-1.5 text-center">
                      <input
                        type="checkbox"
                        checked={row.selected}
                        onChange={(e) =>
                          updateRow(row.rowNumber, { selected: e.target.checked })
                        }
                      />
                    </td>
                    <td className="px-2 py-1.5 text-center font-mono text-slate-400">
                      {row.rowNumber}
                    </td>
                    <td className="px-2 py-1.5 text-center font-mono text-[11px]">
                      <div>{row.orderDate}</div>
                      <div className="text-slate-400">
                        → {row.requestedDeliveryDate || "-"}
                      </div>
                    </td>
                    <td className="px-2 py-1.5">
                      <select
                        value={row.vendorId ?? ""}
                        onChange={(e) =>
                          updateRow(row.rowNumber, {
                            vendorId: e.target.value || null,
                          })
                        }
                        className={`w-32 rounded border px-1.5 py-1 text-xs ${
                          row.vendorId
                            ? "border-slate-300"
                            : "border-amber-400 bg-amber-50 font-semibold text-amber-900"
                        }`}
                      >
                        <option value="">[신규] {row.vendorNameRaw}</option>
                        {vendors.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-1.5">
                      <div className="max-w-56 truncate font-medium text-slate-900">
                        {row.standardItemName || row.itemNameRaw}
                      </div>
                      {row.standardItemName &&
                        row.standardItemName !== row.itemNameRaw && (
                          <div className="max-w-56 truncate text-[10px] text-emerald-700">
                            원본: {row.itemNameRaw}
                          </div>
                        )}
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        type="text"
                        value={row.deliveryLocation}
                        onChange={(e) =>
                          updateRow(row.rowNumber, {
                            deliveryLocation: e.target.value,
                            deliveryLocationInferred: true,
                          })
                        }
                        className="w-32 rounded border border-slate-300 px-1.5 py-1 text-xs"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-center">
                      <select
                        value={row.isConsigned ? "Y" : "N"}
                        onChange={(e) =>
                          updateRow(row.rowNumber, {
                            isConsigned: e.target.value === "Y",
                          })
                        }
                        className={`rounded border px-1.5 py-1 text-xs font-semibold ${
                          row.isConsigned
                            ? "border-amber-300 bg-amber-50 text-amber-800"
                            : "border-slate-300"
                        }`}
                      >
                        <option value="Y">사급</option>
                        <option value="N">일반</option>
                      </select>
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono">
                      <input
                        type="number"
                        step="any"
                        value={row.orderQty}
                        onChange={(e) =>
                          updateRow(row.rowNumber, {
                            orderQty: Number(e.target.value || 0),
                          })
                        }
                        className="w-20 rounded border border-slate-300 px-1.5 py-1 text-right text-xs"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono">
                      <input
                        type="number"
                        step="any"
                        value={row.unitPrice}
                        onChange={(e) =>
                          updateRow(row.rowNumber, {
                            unitPrice: Number(e.target.value || 0),
                          })
                        }
                        className="w-20 rounded border border-slate-300 px-1.5 py-1 text-right text-xs"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      {row.warnings.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {row.warnings.map((w, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900"
                            >
                              <AlertTriangle className="h-2.5 w-2.5" />
                              {w}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-[11px] text-emerald-600">정상</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs text-slate-600">
              선택됨: <strong>{selectedVisibleRows.length}행</strong> (동일 발주일·업체 단위로 발주서 자동 묶음)
            </span>
            <button
              type="button"
              disabled={committing || selectedVisibleRows.length === 0}
              onClick={handleCommit}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {committing
                ? "일괄 등록 중..."
                : `선택 ${selectedVisibleRows.length}행 발주서 일괄 등록`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
