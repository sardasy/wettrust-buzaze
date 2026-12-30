"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  CheckCircle2,
  FileText,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { filterCustomerOrders } from "../views/order-filters";
import { OrderDeliveryEditor } from "./OrderDeliveryEditor";
import { MonthlyOrdersPanel } from "./MonthlyOrdersPanel";
import { OrderIntakeQueueSection } from "./OrderIntakeQueueSection";
import { kstDate } from "@/modules/m7/shared/time";

interface CustomerOrderLineView {
  id: string;
  lineNo: number;
  rawName: string;
  spec: string | null;
  pcsQty: number | null;
  eaQty: number | null;
  ctQty: number | null;
  needsQtyReview: boolean;
  qtyWarning: string | null;
  finishedItemCode: string | null;
  finishedItemName: string | null;
  finishedItemSpec: string | null;
  matched: boolean;
  matchReason: string | null;
  bomStatus: "EFFECTIVE" | "PENDING" | "NONE";
}

interface CustomerOrderView {
  id: string;
  orderNo: string;
  customerName: string;
  businessNo: string | null;
  orderDate: string | null;
  dueDate: string;
  deliveryLocation: string | null;
  note: string | null;
  documentId?: string | null;
  ecountOrderNo?: string | null;
  fileName: string | null;
  fileSha256: string;
  status: "RECEIVED" | "CONVERTED" | "CANCELLED";
  receivedBy: string;
  receivedAt: string;
  convertedBy: string | null;
  convertedAt: string | null;
  productionOrderId: string | null;
  productionOrder: {
    id: string;
    orderNo: string;
    orderedOn: string;
    manufacturer: { id: string; code: string; name: string };
  } | null;
  totalEaQty: number;
  totalPcsQty: number;
  totalCtQty: number;
  queueItems?: Array<{ id: string; status: string }>;
  editLogs?: React.ComponentProps<typeof OrderDeliveryEditor>["order"]["editLogs"];
  lines: CustomerOrderLineView[];
}

interface ParsedPdfLine {
  lineNo: number;
  rawName: string;
  spec: string;
  pcs: number | null;
  ea: number | null;
  orderQty: number;
  ct: number | null;
  needsQtyReview: boolean;
  qtyWarning: string | null;
  finishedItemCode: string;
  finishedItemName: string;
  finishedItemSpec: string;
  matched: boolean;
  matchReason: string;
  bomStatus: "EFFECTIVE" | "PENDING" | "NONE";
}

interface ParsedPdfDraft {
  documentId?: string;
  fileName: string;
  fileSha256: string;
  duplicateOrder: { id: string; orderNo: string; customerName: string; status: string } | null;
  orderNo: string;
  customerName: string;
  businessNo: string;
  orderDate: string;
  dueDate: string;
  dueDateRaw?: string;
  hasSplitDelivery?: boolean;
  deliveryLocation: string;
  note: string;
  warnings: string[];
  partialParseBlocked?: boolean;
  lines: ParsedPdfLine[];
}

interface PreviewData {
  materials: {
    materialItemCode: string;
    materialItemName: string | null;
    unit: string;
    qty: number;
  }[];
  products?: {
    finishedItemCode: string;
    error?: string | null;
  }[];
}

const STATUS_BADGE: Record<string, string> = {
  RECEIVED: "bg-sky-100 text-sky-800",
  CONVERTED: "bg-emerald-100 text-emerald-800",
  CANCELLED: "bg-slate-100 text-slate-500",
};

const STATUS_LABEL: Record<string, string> = {
  RECEIVED: "접수됨",
  CONVERTED: "전환완료",
  CANCELLED: "취소됨",
};

export function CustomerOrderIntakePanel({
  onGoToProductionOrders,
}: {
  onGoToProductionOrders: () => void;
}) {
  const [orders, setOrders] = useState<CustomerOrderView[]>([]);
  const [manufacturers, setManufacturers] = useState<{ id: string; code: string; name: string }[]>([]);
  const [finishedItems, setFinishedItems] = useState<{ id: string; ecountCode: string | null; name: string; spec: string | null }[]>([]);
  const [showMonthly, setShowMonthly] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"ALL" | "RECEIVED" | "CONVERTED" | "CANCELLED">("ALL");
  const [orderNumberQuery, setOrderNumberQuery] = useState("");
  const [loading, setLoading] = useState(false);

  // Step 1: PDF Intake draft
  const [pdfDraft, setPdfDraft] = useState<ParsedPdfDraft | null>(null);
  const [intakeNotice, setIntakeNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Step 2 & 3: Selected order for conversion
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [convertMfrId, setConvertMfrId] = useState<string>("");
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const [convertNotice, setConvertNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Ensure server session exists in local dev mode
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

  const loadOrders = useCallback(async () => {
    const res = await fetch("/api/m7/customer-orders", { cache: "no-store" });
    if (!res.ok) return;
    const json = await res.json();
    setOrders(json.orders ?? []);
    setManufacturers(json.manufacturers ?? []);
    setFinishedItems(json.finishedItems ?? []);
    setConvertMfrId((prev) => prev || json.manufacturers?.[0]?.id || "");
  }, []);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  const selectedOrder = orders.find((o) => o.id === selectedOrderId) ?? null;

  // Auto-load BOM requirement preview when selecting an order & manufacturer
  useEffect(() => {
    if (!selectedOrder || selectedOrder.status !== "RECEIVED" || !convertMfrId) {
      setPreview(null);
      setPreviewErr(null);
      return;
    }
    const validLines = selectedOrder.lines
      .filter((l) => l.finishedItemCode && l.eaQty && l.eaQty > 0)
      .map((l) => ({ finishedItemCode: l.finishedItemCode!, orderQty: l.eaQty! }));
    if (validLines.length === 0) {
      setPreview(null);
      setPreviewErr(null);
      return;
    }
    let active = true;
    setPreviewErr(null);
    fetch("/api/m7/production-orders/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manufacturerId: convertMfrId, lines: validLines }),
    })
      .then(async (r) => {
        const j = await r.json();
        if (!active) return;
        if (!r.ok) {
          setPreview(null);
          setPreviewErr(j.message || "소요량 미리보기 불가");
        } else {
          setPreview(j);
        }
      })
      .catch(() => {
        if (active) setPreviewErr("소요량 미리보기 호출 오류");
      });
    return () => {
      active = false;
    };
  }, [selectedOrder, convertMfrId]);

  const handleUploadPdf = async (file: File | undefined) => {
    if (!file) return;
    setLoading(true);
    setIntakeNotice(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/m7/production-orders/parse-pdf", {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "발주요청서 PDF 파싱 실패");
      if (!json.lines || json.lines.length === 0) {
        setPdfDraft(null);
        setIntakeNotice({
          type: "err",
          text: json.warnings?.[0] || "PDF에서 발주 품목 표를 찾지 못했습니다.",
        });
        return;
      }
      setPdfDraft(json as ParsedPdfDraft);
      if (json.duplicateOrder) {
        setIntakeNotice({
          type: "err",
          text: `이미 접수된 동일한 PDF 파일입니다 (주문번호: ${json.duplicateOrder.orderNo} · ${json.duplicateOrder.customerName}).`,
        });
      }
    } catch (e) {
      setIntakeNotice({ type: "err", text: e instanceof Error ? e.message : "PDF 업로드 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleSaveOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pdfDraft) return;
    setLoading(true);
    setIntakeNotice(null);
    try {
      const res = await fetch("/api/m7/customer-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderNo: pdfDraft.orderNo,
          customerName: pdfDraft.customerName,
          businessNo: pdfDraft.businessNo,
          orderDate: pdfDraft.orderDate || null,
          dueDate: pdfDraft.dueDate,
          dueDateRaw: pdfDraft.dueDateRaw || null,
          hasSplitDelivery: Boolean(pdfDraft.hasSplitDelivery),
          partialParseBlocked: Boolean(pdfDraft.partialParseBlocked),
          deliveryLocation: pdfDraft.deliveryLocation,
          note: pdfDraft.note,
          documentId: pdfDraft.documentId || null,
          fileName: pdfDraft.fileName,
          fileSha256: pdfDraft.fileSha256,
          lines: pdfDraft.lines.map((l) => ({
            lineNo: l.lineNo,
            rawName: l.rawName,
            spec: l.spec,
            pcsQty: l.pcs,
            eaQty: l.orderQty > 0 ? l.orderQty : null,
            ctQty: l.ct,
            needsQtyReview: l.needsQtyReview || l.orderQty <= 0,
            qtyWarning: l.qtyWarning,
            finishedItemCode: l.finishedItemCode || null,
            matched: l.matched,
            matchReason: l.matchReason,
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "주문 접수 실패");
      setPdfDraft(null);
      setIntakeNotice({
        type: "ok",
        text: `고객 주문 ${json.orderNo} (${json.customerName}) 접수 완료 — 아래 목록에서 '생산발주 전환'을 진행하세요.`,
      });
      await loadOrders();
      setSelectedOrderId(json.id);
    } catch (err) {
      setIntakeNotice({ type: "err", text: err instanceof Error ? err.message : "주문 접수 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handlePatchOrderLine = async (
    orderId: string,
    lineId: string,
    patch: { finishedItemCode?: string | null; eaQty?: number | null; needsQtyReview?: boolean }
  ) => {
    setConvertNotice(null);
    const res = await fetch(`/api/m7/customer-orders/${orderId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lines: [{ id: lineId, ...patch }] }),
    });
    if (res.ok) {
      await loadOrders();
    }
  };

  const handleConvertOrder = async () => {
    if (!selectedOrder) return;
    setLoading(true);
    setConvertNotice(null);
    try {
      const res = await fetch(`/api/m7/customer-orders/${selectedOrder.id}/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manufacturerId: convertMfrId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "생산발주 전환 실패");
      const totalEa = (json.productionOrder?.lines ?? []).reduce(
        (s: number, l: { orderQty: number }) => s + l.orderQty,
        0
      );
      setConvertNotice({
        type: "ok",
        text: `생산발주 ${json.productionOrder.orderNo} (${totalEa.toLocaleString("ko-KR")} EA) 확정 및 MRP 네팅 자동 완료!`,
      });
      await loadOrders();
    } catch (err) {
      setConvertNotice({ type: "err", text: err instanceof Error ? err.message : "전환 오류" });
    } finally {
      setLoading(false);
    }
  };

  const filteredOrders = filterCustomerOrders(orders, statusFilter, orderNumberQuery);
  // ADR-003: 처리하지 않은 변경·취소 요청이 있으면 서버도 전환을 거부한다(409 PENDING_ORDER_CHANGE).
  const pendingChangeCount = (selectedOrder?.queueItems ?? []).filter((qi) =>
    ["NEEDS_CHANGE_CONFIRM", "NEEDS_BODY_REVIEW", "NEEDS_PRODUCTION_ADJUST"].includes(qi.status)
  ).length;
  const canConvertSelected =
    selectedOrder !== null &&
    selectedOrder.status === "RECEIVED" &&
    pendingChangeCount === 0 &&
    Boolean(convertMfrId) &&
    selectedOrder.lines.length > 0 &&
    selectedOrder.lines.every(
      (l) =>
        Boolean(l.finishedItemCode) &&
        l.matched &&
        l.bomStatus === "EFFECTIVE" &&
        l.eaQty !== null &&
        l.eaQty > 0 &&
        !l.needsQtyReview
    );

  return (
    <div className="space-y-4">
      <div className="flex gap-2" aria-label="주문현황 보기">
        {[false, true].map((monthly) => (
          <button key={String(monthly)} type="button" aria-pressed={showMonthly === monthly}
            onClick={() => setShowMonthly(monthly)}
            className={`rounded border px-3 py-1.5 text-sm ${showMonthly === monthly ? "border-indigo-700 bg-indigo-50 text-indigo-800" : "border-slate-300"}`}>
            {monthly ? "월별 수주" : "접수·전환"}
          </button>
        ))}
      </div>
      {showMonthly ? <MonthlyOrdersPanel /> : <div className="space-y-4">
      <OrderIntakeQueueSection onOrderAccepted={() => void loadOrders()} />
      {/* Step 1: Upload Customer PO PDF */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <FileText className="h-4 w-4 text-indigo-600" />
              1. 고객 발주요청서 PDF 접수
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              발주요청서 PDF를 업로드하면 주문번호·고객사·납기·품목(EA/PCS/CT)을 자동 추출해 주문으로 접수합니다.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {pdfDraft && (
              <button
                type="button"
                onClick={() => {
                  setPdfDraft(null);
                  setIntakeNotice(null);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                <X className="h-3.5 w-3.5" />
                닫기
              </button>
            )}
            <label
              className={`inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 ${
                loading ? "cursor-wait opacity-75" : "cursor-pointer"
              }`}
            >
              {loading ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  PDF 분석·OCR 중...
                </>
              ) : (
                <>
                  <FileText className="h-3.5 w-3.5" />
                  발주요청서 업로드 (.pdf)
                </>
              )}
              <input
                type="file"
                accept=".pdf,application/pdf"
                className="hidden"
                disabled={loading}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.currentTarget.value = "";
                  void handleUploadPdf(f);
                }}
              />
            </label>
          </div>
        </div>

        {intakeNotice && (
          <div
            className={`mt-3 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${
              intakeNotice.type === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-rose-200 bg-rose-50 text-rose-900"
            }`}
          >
            <div className="flex items-center gap-2">
              {intakeNotice.type === "ok" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
              )}
              <span>{intakeNotice.text}</span>
            </div>
            <button type="button" onClick={() => setIntakeNotice(null)} className="rounded p-0.5 hover:bg-white/60">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {pdfDraft && (
          <form onSubmit={handleSaveOrder} className="mt-3 space-y-3 rounded-lg border border-indigo-200 bg-indigo-50/40 p-3.5">
            {pdfDraft.warnings.length > 0 && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
                {pdfDraft.warnings.map((w, i) => (
                  <div key={i}>{w}</div>
                ))}
              </div>
            )}
            {pdfDraft.dueDate && pdfDraft.dueDate < kstDate(new Date()) && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>
                  <strong>과거 납기일 경고:</strong> 추출된 납기일(<code>{pdfDraft.dueDate}</code>)이 오늘 이전입니다. 실제 생산 목표 납기일로 확인·수정한 뒤 접수하세요.
                </span>
              </div>
            )}
            {pdfDraft.note && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>
                  <strong>비고:</strong> {pdfDraft.note}
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">주문번호</label>
                <input
                  type="text"
                  value={pdfDraft.orderNo}
                  onChange={(e) => setPdfDraft({ ...pdfDraft, orderNo: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                  required
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">고객사</label>
                <input
                  type="text"
                  value={pdfDraft.customerName}
                  onChange={(e) => setPdfDraft({ ...pdfDraft, customerName: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  required
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">납기일</label>
                <input
                  type="date"
                  value={pdfDraft.dueDate}
                  onChange={(e) => setPdfDraft({ ...pdfDraft, dueDate: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  required
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">납품처</label>
                <input
                  type="text"
                  value={pdfDraft.deliveryLocation}
                  onChange={(e) => setPdfDraft({ ...pdfDraft, deliveryLocation: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-2.5 py-2">순번</th>
                    <th className="px-2.5 py-2">품명 / 규격</th>
                    <th className="px-2.5 py-2">매칭 완제품 품번</th>
                    <th className="px-2.5 py-2 text-right">EA (발주수량)</th>
                    <th className="px-2.5 py-2 text-right">PCS / CT</th>
                    <th className="px-2.5 py-2">BOM 상태</th>
                    <th className="px-2.5 py-2">삭제</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {pdfDraft.lines.map((line, idx) => (
                    <tr key={`${line.lineNo}-${idx}`} className={line.needsQtyReview ? "bg-amber-50/50" : undefined}>
                      <td className="px-2.5 py-2 font-mono text-slate-500">{idx + 1}</td>
                      <td className="px-2.5 py-2">
                        <div className="font-semibold text-slate-900">{line.rawName}</div>
                        <div className="text-[11px] text-slate-500">{line.spec || "-"}</div>
                      </td>
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          list="sales-finished-items"
                          value={line.finishedItemCode}
                          onChange={(e) => {
                            const val = e.target.value;
                            setPdfDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    lines: prev.lines.map((l, i) =>
                                      i === idx
                                        ? { ...l, finishedItemCode: val, matched: Boolean(val.trim()), matchReason: "수동 선택" }
                                        : l
                                    ),
                                  }
                                : prev
                            );
                          }}
                          placeholder="품번 선택"
                          className="w-36 rounded border border-slate-300 px-2 py-1 font-mono text-xs"
                        />
                        <div className="mt-0.5 text-[10px] text-slate-500">{line.matchReason}</div>
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={line.orderQty > 0 ? line.orderQty : ""}
                          placeholder="EA 입력"
                          onChange={(e) => {
                            const n = Number(e.target.value);
                            const nextQty = Number.isInteger(n) && n > 0 ? n : 0;
                            setPdfDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    lines: prev.lines.map((l, i) =>
                                      i === idx
                                        ? {
                                            ...l,
                                            orderQty: nextQty,
                                            ea: nextQty > 0 ? nextQty : null,
                                            needsQtyReview: nextQty <= 0,
                                            qtyWarning: nextQty > 0 ? null : l.qtyWarning,
                                          }
                                        : l
                                    ),
                                  }
                                : prev
                            );
                          }}
                          className="w-24 rounded border border-slate-300 px-2 py-1 text-right text-xs font-semibold"
                        />
                        {line.qtyWarning && (
                          <div className="mt-0.5 text-left text-[10px] text-amber-800">{line.qtyWarning}</div>
                        )}
                      </td>
                      <td className="px-2.5 py-2 text-right text-[11px] text-slate-600">
                        {line.pcs ? `${line.pcs.toLocaleString("ko-KR")} pcs` : "-"}
                        {line.ct ? ` / ${line.ct} CT` : ""}
                      </td>
                      <td className="px-2.5 py-2">
                        {line.bomStatus === "EFFECTIVE" ? (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                            적용중 BOM
                          </span>
                        ) : line.bomStatus === "PENDING" ? (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                            미승인 BOM
                          </span>
                        ) : (
                          <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-800">
                            BOM 미등록
                          </span>
                        )}
                      </td>
                      <td className="px-2.5 py-2">
                        <button
                          type="button"
                          onClick={() =>
                            setPdfDraft((prev) =>
                              prev ? { ...prev, lines: prev.lines.filter((_, i) => i !== idx) } : prev
                            )
                          }
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-600">
                총 {pdfDraft.lines.length}행 · 합계{" "}
                <strong>
                  {pdfDraft.lines.reduce((s, l) => s + (l.orderQty || 0), 0).toLocaleString("ko-KR")} EA
                </strong>
              </span>
              <button
                type="submit"
                disabled={loading || Boolean(pdfDraft.duplicateOrder) || Boolean(pdfDraft.partialParseBlocked) || pdfDraft.lines.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                주문 접수
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Step 2: Order List */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <h4 className="text-xs font-bold text-slate-800">2. 고객 주문현황 ({filteredOrders.length}건)</h4>
          <div className="flex flex-wrap items-center gap-1.5">
            <label className="text-xs text-slate-700">
              <span className="sr-only">주문번호 검색</span>
              <input
                type="search"
                value={orderNumberQuery}
                onChange={(event) => setOrderNumberQuery(event.target.value)}
                placeholder="주문번호 검색"
                className="w-44 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
            </label>
            {(["ALL", "RECEIVED", "CONVERTED", "CANCELLED"] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                aria-pressed={statusFilter === st}
                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                  statusFilter === st
                    ? "bg-indigo-600 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {st === "ALL" ? "전체" : STATUS_LABEL[st]}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void loadOrders()}
              className="ml-1 rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50"
              title="새로고침"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="px-3 py-2">주문번호</th>
                <th className="px-3 py-2">고객사</th>
                <th className="px-3 py-2">납기일</th>
                <th className="px-3 py-2 text-right">라인 / 합계 EA</th>
                <th className="px-3 py-2">상태</th>
                <th className="px-3 py-2">연결 생산발주</th>
                <th className="px-3 py-2">접수 / 전환</th>
                <th className="px-3 py-2">액션</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredOrders.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                    {orderNumberQuery.trim() || statusFilter !== "ALL"
                      ? "조회 조건에 맞는 고객 주문이 없습니다."
                      : '접수된 고객 주문이 없습니다. 상단 "발주요청서 업로드 (.pdf)"로 주문을 접수하세요.'}
                  </td>
                </tr>
              ) : (
                filteredOrders.map((o) => (
                  <tr
                    key={o.id}
                    className={`hover:bg-slate-50/70 ${selectedOrderId === o.id ? "bg-indigo-50/50" : ""}`}
                  >
                    <td className="px-3 py-2.5 font-mono font-semibold text-slate-900">
                      <div>{o.orderNo}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-sans text-[10px] font-normal">
                        {o.documentId && (
                          <a
                            href={`/api/m7/intake-documents/${o.documentId}/download`}
                            className="text-indigo-600 underline hover:text-indigo-800"
                          >
                            원본 PDF
                          </a>
                        )}
                        {o.ecountOrderNo && (
                          <span className="rounded bg-slate-100 px-1 text-slate-600">
                            ECOUNT: {o.ecountOrderNo}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-slate-800">{o.customerName}</div>
                      {o.deliveryLocation && (
                        <div className="text-[10px] text-slate-500">{o.deliveryLocation}</div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-slate-700">{o.dueDate}</td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="font-semibold text-slate-900">
                        {o.lines.length}행 · {o.totalEaQty.toLocaleString("ko-KR")} EA
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {o.totalPcsQty.toLocaleString("ko-KR")} PCS / {o.totalCtQty} CT
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          STATUS_BADGE[o.status] ?? "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {STATUS_LABEL[o.status] ?? o.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      {o.productionOrder ? (
                        <button
                          type="button"
                          onClick={onGoToProductionOrders}
                          className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-violet-700 underline decoration-violet-300 hover:text-violet-900"
                        >
                          {o.productionOrder.orderNo} ({o.productionOrder.manufacturer.name})
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">미전환</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-slate-500">
                      <div>접수: {o.receivedBy}</div>
                      {o.convertedBy && <div>전환: {o.convertedBy}</div>}
                    </td>
                    <td className="px-3 py-2.5">
                      {o.status === "RECEIVED" ? (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedOrderId(o.id);
                            setConvertNotice(null);
                          }}
                          className="rounded-lg bg-violet-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-violet-700"
                        >
                          생산발주 전환
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setSelectedOrderId(selectedOrderId === o.id ? null : o.id)}
                          className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                        >
                          상세
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Step 3: Conversion Panel */}
      {selectedOrder && (
        <div className="rounded-xl border border-violet-200 bg-white p-4 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h4 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Boxes className="h-4 w-4 text-violet-600" />
                {selectedOrder.status === "RECEIVED" ? "3. 생산발주 전환" : "주문 상세"} — {selectedOrder.orderNo} ({selectedOrder.customerName})
              </h4>
              {selectedOrder.status === "RECEIVED" && (
                <p className="mt-0.5 text-xs text-slate-500">
                  제조사를 선택하고 BOM 상태와 소요량을 확인한 뒤 전환 확정하면 생산발주 확정 + MRP 네팅이 한 번에 실행됩니다.
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setSelectedOrderId(null)}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {convertNotice && (
            <div
              className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-xs font-medium ${
                convertNotice.type === "ok"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                  : "border-rose-200 bg-rose-50 text-rose-900"
              }`}
            >
              <div className="flex items-center gap-2">
                {convertNotice.type === "ok" ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                ) : (
                  <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
                )}
                <span>{convertNotice.text}</span>
              </div>
              {convertNotice.type === "ok" && (
                <button
                  type="button"
                  onClick={onGoToProductionOrders}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800"
                >
                  생산발주현황으로 이동
                  <ArrowRight className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">생산 제조소</label>
              <select
                value={convertMfrId}
                disabled={selectedOrder.status !== "RECEIVED"}
                onChange={(e) => setConvertMfrId(e.target.value)}
                className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold"
              >
                <option value="">선택...</option>
                {manufacturers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.code})
                  </option>
                ))}
              </select>
            </div>
            <div className="text-xs text-slate-600">
              총 <strong>{selectedOrder.totalEaQty.toLocaleString("ko-KR")} EA</strong>
            </div>
          </div>

          <OrderDeliveryEditor
            key={selectedOrder.id}
            order={selectedOrder}
            blocked={(selectedOrder.queueItems ?? []).some((qi) => ["NEEDS_CHANGE_CONFIRM", "NEEDS_BODY_REVIEW"].includes(qi.status))}
            onSaved={loadOrders}
          />

          {/* Order Lines BOM Check */}
          <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                <tr>
                  <th className="px-2.5 py-2">순번</th>
                  <th className="px-2.5 py-2">원품명 / 규격</th>
                  <th className="px-2.5 py-2">완제품 품번</th>
                  <th className="px-2.5 py-2 text-right">EA 수량</th>
                  <th className="px-2.5 py-2">BOM 상태</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {selectedOrder.lines.map((l) => (
                  <tr key={l.id} className={l.bomStatus !== "EFFECTIVE" || l.needsQtyReview ? "bg-amber-50/40" : ""}>
                    <td className="px-2.5 py-2 font-mono text-slate-500">{l.lineNo}</td>
                    <td className="px-2.5 py-2">
                      <div className="font-semibold text-slate-900">{l.rawName}</div>
                      <div className="text-[11px] text-slate-500">{l.spec || "-"}</div>
                    </td>
                    <td className="px-2.5 py-2">
                      {selectedOrder.status === "RECEIVED" ? (
                        <input
                          type="text"
                          list="sales-finished-items"
                          defaultValue={l.finishedItemCode ?? ""}
                          onBlur={(e) => {
                            const val = e.target.value.trim();
                            if (val !== (l.finishedItemCode ?? "")) {
                              void handlePatchOrderLine(selectedOrder.id, l.id, { finishedItemCode: val || null });
                            }
                          }}
                          className="w-36 rounded border border-slate-300 px-2 py-1 font-mono text-xs"
                        />
                      ) : (
                        <span className="font-mono font-semibold">{l.finishedItemCode}</span>
                      )}
                    </td>
                    <td className="px-2.5 py-2 text-right font-semibold">
                      {l.eaQty !== null ? `${l.eaQty.toLocaleString("ko-KR")} EA` : <span className="text-rose-600">미입력</span>}
                    </td>
                    <td className="px-2.5 py-2">
                      {l.bomStatus === "EFFECTIVE" ? (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                          적용중 BOM
                        </span>
                      ) : l.bomStatus === "PENDING" ? (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                          미승인 BOM (적용 필요)
                        </span>
                      ) : (
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-800">
                          BOM 미등록
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* BOM Requirement Preview */}
          {previewErr && (
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {previewErr}
            </div>
          )}
          {preview && Array.isArray(preview.materials) && preview.materials.length > 0 && (
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <div className="mb-2 text-[11px] font-bold text-slate-700">
                예상 부자재 소요량 미리보기 ({preview.materials.length}개 자재 합산)
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                {preview.materials.map((pl) => (
                  <div
                    key={`${pl.materialItemCode}-${pl.unit}`}
                    className="flex items-center justify-between rounded border border-slate-200 bg-white px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="truncate pr-2">
                      <span className="font-semibold text-slate-800">{pl.materialItemName ?? pl.materialItemCode}</span>
                      <span className="ml-1 font-mono text-[10px] text-slate-400">{pl.materialItemCode}</span>
                    </div>
                    <span className="shrink-0 font-mono font-bold text-indigo-700">
                      {Number(pl.qty).toLocaleString("ko-KR")} {pl.unit}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {selectedOrder.status === "RECEIVED" && (
            <div className="mt-4 flex items-center justify-end gap-2">
              {!canConvertSelected && (
                <span className="text-[11px] font-semibold text-rose-700">
                  {pendingChangeCount > 0
                    ? `처리하지 않은 변경·취소 요청 ${pendingChangeCount}건을 접수 대기 큐에서 먼저 처리하세요.`
                    : "모든 라인의 품번 매칭 · 적용중 BOM · EA 수량 확인이 완료되어야 전환할 수 있습니다."}
                </span>
              )}
              <button
                type="button"
                disabled={loading || !canConvertSelected}
                onClick={handleConvertOrder}
                className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-violet-700 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                전환 확정 (생산발주 확정 + MRP 자동 실행)
              </button>
            </div>
          )}
        </div>
      )}

      <datalist id="sales-finished-items">
        {finishedItems.map((it) => (
          <option key={it.id} value={it.ecountCode ?? ""}>
            {it.name} {it.spec ? `(${it.spec})` : ""}
          </option>
        ))}
      </datalist>
      </div>}
    </div>
  );
}
