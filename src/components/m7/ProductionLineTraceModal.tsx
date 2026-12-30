"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileText,
  History,
  X,
} from "lucide-react";
import { kstDateTime } from "@/modules/m7/shared/time";

interface TraceResponse {
  productionLine: {
    id: string;
    orderId: string;
    orderNo: string;
    lineNo: number;
    manufacturerCode: string | null;
    manufacturerName: string | null;
    warehouseCode: string | null;
    finishedItemCode: string;
    finishedItemName: string;
    orderQty: number;
    completedQty: number;
    dueDate: string;
    status: string;
    confirmedBy: string | null;
    confirmedAt: string | null;
  };
  customerOrders: {
    attributedLines: Array<{
      customerOrderId: string;
      orderNo: string;
      customerName: string;
      dueDate: string;
      status: string;
      lineNo: number;
      rawName: string;
      attributedEaQty: number;
      document: {
        id: string;
        fileName: string;
        sha256: string;
        downloadUrl: string;
      } | null;
      editLogs: Array<{
        id: string;
        lineNo: number | null;
        field: string;
        beforeValue: string | null;
        afterValue: string | null;
        reason: string;
        editedBy: string;
        editedAt: string;
      }>;
    }>;
    totalAttributedOrderQty: number;
    unlinkedOrderQty: number;
    attributionStatus: "FULLY_ATTRIBUTED" | "PARTIAL_ATTRIBUTED" | "UNVERIFIED";
  };
  bomAndRequirements: {
    activeSnapshotId: string | null;
    bomVersionId: string | null;
    fixedBy: string | null;
    fixedAt: string | null;
    snapshotHistoryCount: number;
    lines: Array<{
      bomLineNo: string;
      materialItemCode: string;
      stage: string;
      procurementType: string;
      grossStockQty: string;
      stockUnit: string;
    }>;
  };
  materialProcurementAndSettlement: Array<{
    poLineId: string;
    poNumber: string;
    lineCode: string;
    vendorName: string;
    materialItemCode: string | null;
    itemName: string;
    unit: string;
    orderedQty: number;
    receivedNetQty: number;
    receipts: Array<{
      id: string;
      receiptCode: string;
      arrivedDate: string | null;
      receiptDate: string;
      registeredAt: string;
      registeredBy: string | null;
      type: string;
      status: string;
      qty: number;
    }>;
    settlement: {
      state: "UNLINKED" | "PARTIAL_SETTLED" | "UNPAID" | "PAID_CLOSED";
      settledQty: number;
      settledSupplyAmount: string;
      pendingProposalCount: number;
    };
  }>;
  warehouseTransfers: Array<{
    id: string;
    transferNo: string;
    materialItemCode: string;
    fromWarehouseCode: string;
    toWarehouseCode: string;
    qty: string;
    status: string;
    requestedDate: string;
  }>;
  productionLotsAndShipments: {
    completions: Array<{
      id: string;
      seq: number;
      qty: number;
      cumulativeQty: number;
      completedOn: string;
      enteredBy: string;
      lot: {
        id: string;
        lotNo: string;
        evidences: Array<{
          id: string;
          type: string;
          title: string;
          registeredBy: string;
        }>;
        releaseDecisions: Array<{
          id: string;
          status: string;
          decidedBy: string;
          decidedAt: string;
        }>;
        shipments: Array<{
          id: string;
          customerName: string;
          qty: string;
          unit: string;
          shippedOn: string;
        }>;
      } | null;
    }>;
    qualityInspections: Array<{
      id: string;
      recordType: string;
      lotNo: string | null;
      result: string;
      inspectedOn: string;
      recordedBy: string;
    }>;
  };
  forecast: {
    orderedQty: number;
    effectiveCompletedQty: number;
    warehouseOnHandQty: number;
    remainingProductionQty: number;
    unattributedWarehouseReceiptQty: number;
    forecastHidden: boolean;
    completedUnreceivedQty: number | null;
    projectedStockQty: number | null;
  };
}

const SETTLEMENT_BADGE: Record<
  "UNLINKED" | "PARTIAL_SETTLED" | "UNPAID" | "PAID_CLOSED",
  { label: string; cls: string }
> = {
  PAID_CLOSED: {
    label: "정산·마감 확정",
    cls: "bg-emerald-100 text-emerald-800 border-emerald-200",
  },
  UNPAID: {
    label: "정산 확인 · 미지급(마감 전)",
    cls: "bg-sky-100 text-sky-800 border-sky-200",
  },
  PARTIAL_SETTLED: {
    label: "부분 정산",
    cls: "bg-amber-100 text-amber-900 border-amber-200",
  },
  UNLINKED: {
    label: "정산 연결 누락",
    cls: "bg-slate-100 text-slate-700 border-slate-200",
  },
};

export function ProductionLineTraceModal({
  lineId,
  onClose,
}: {
  lineId: string;
  onClose: () => void;
}) {
  const [trace, setTrace] = useState<TraceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    fetch(`/api/m7/production-lines/${encodeURIComponent(lineId)}/trace`, {
      cache: "no-store",
    })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(json.message || `이력 조회 실패 (${res.status})`);
        }
        if (active) setTrace(json as TraceResponse);
      })
      .catch((e) => {
        if (active) {
          setError(e instanceof Error ? e.message : "이력 조회 중 오류가 발생했습니다.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [lineId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-indigo-600" />
            <h3 className="text-sm font-bold text-slate-900">
              발주행 중심 주문 ~ 정산·지급 전체 이력 역추적
            </h3>
            {trace && (
              <span className="rounded bg-indigo-100 px-2 py-0.5 font-mono text-xs font-bold text-indigo-900">
                {trace.productionLine.orderNo}-#{trace.productionLine.lineNo}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {loading && (
            <div className="py-12 text-center text-slate-500">
              주문·BOM·입고·LOT·출하·정산 이력을 재구성하는 중입니다...
            </div>
          )}

          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-rose-900">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {trace && (
            <>
              {/* 1. 생산발주 기본 정보 & 전망 재고 분리 */}
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                  <div className="text-[11px] font-bold text-slate-500">생산발주 라인</div>
                  <div className="mt-1 text-sm font-bold text-slate-900">
                    {trace.productionLine.finishedItemName}{" "}
                    <span className="font-mono text-xs text-slate-500">
                      ({trace.productionLine.finishedItemCode})
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-3 text-[11px] text-slate-600">
                    <span>
                      제조소:{" "}
                      <strong>
                        {trace.productionLine.manufacturerName ?? "-"} (
                        {trace.productionLine.warehouseCode ?? "-"})
                      </strong>
                    </span>
                    <span>
                      납기: <strong>{trace.productionLine.dueDate}</strong>
                    </span>
                    <span>
                      확정:{" "}
                      <strong>
                        {trace.productionLine.confirmedBy ?? "-"}
                        {trace.productionLine.confirmedAt
                          ? ` (${kstDateTime(trace.productionLine.confirmedAt)})`
                          : ""}
                      </strong>
                    </span>
                  </div>
                </div>

                <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-indigo-900">
                      실재고 · 전망 재고 분리 (창고이동 재차감 금지)
                    </span>
                    {trace.forecast.forecastHidden ? (
                      <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                        미귀속 입고 {trace.forecast.unattributedWarehouseReceiptQty.toLocaleString("ko-KR")} EA — 전망 숨김
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                        <CheckCircle2 className="h-3 w-3" />
                        귀속 확인됨
                      </span>
                    )}
                  </div>
                  <div className="mt-2 grid grid-cols-5 gap-2 text-center font-mono">
                    <div className="rounded bg-white p-1.5">
                      <div className="text-[10px] text-slate-500">주문</div>
                      <div className="font-bold text-slate-900">
                        {trace.forecast.orderedQty.toLocaleString("ko-KR")}
                      </div>
                    </div>
                    <div className="rounded bg-white p-1.5">
                      <div className="text-[10px] text-slate-500">생산완료</div>
                      <div className="font-bold text-slate-900">
                        {trace.forecast.effectiveCompletedQty.toLocaleString("ko-KR")}
                      </div>
                    </div>
                    <div className="rounded bg-white p-1.5">
                      <div className="text-[10px] text-slate-500">미생산</div>
                      <div className="font-bold text-slate-900">
                        {trace.forecast.remainingProductionQty.toLocaleString("ko-KR")}
                      </div>
                    </div>
                    <div className="rounded bg-white p-1.5">
                      <div className="text-[10px] text-slate-500">창고 실재고</div>
                      <div className="font-bold text-slate-900">
                        {trace.forecast.warehouseOnHandQty.toLocaleString("ko-KR")}
                      </div>
                    </div>
                    <div className="rounded bg-white p-1.5">
                      <div className="text-[10px] text-indigo-700">전망 합계</div>
                      <div className="font-bold text-indigo-900">
                        {trace.forecast.forecastHidden || trace.forecast.projectedStockQty === null
                          ? "숨김"
                          : trace.forecast.projectedStockQty.toLocaleString("ko-KR")}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* 2. 고객 주문 · 원문 · 수정 이력 */}
              <div className="rounded-xl border border-slate-200 p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-bold text-slate-900">
                    1. 고객 주문 · 원문 PDF · 변경 이력
                  </span>
                  <span className="font-mono text-[11px] text-slate-600">
                    귀속 {trace.customerOrders.totalAttributedOrderQty.toLocaleString("ko-KR")} EA
                    {trace.customerOrders.unlinkedOrderQty > 0
                      ? ` · 미연결(확인 필요) ${trace.customerOrders.unlinkedOrderQty.toLocaleString("ko-KR")} EA`
                      : ""}
                  </span>
                </div>
                {trace.customerOrders.attributedLines.length === 0 ? (
                  <div className="rounded bg-amber-50 p-2 text-[11px] text-amber-900">
                    직접 생성된 생산발주이거나 귀속된 고객 주문 원문이 아직 연결되지 않았습니다(미확인 표시).
                  </div>
                ) : (
                  <div className="space-y-2">
                    {trace.customerOrders.attributedLines.map((cl) => (
                      <div
                        key={`${cl.customerOrderId}-${cl.lineNo}`}
                        className="rounded-lg border border-slate-100 bg-slate-50 p-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="font-bold text-slate-900">{cl.customerName}</span>{" "}
                            <span className="font-mono text-slate-700">{cl.orderNo}</span> · #
                            {cl.lineNo} {cl.rawName} (
                            <strong>{cl.attributedEaQty.toLocaleString("ko-KR")} EA</strong>, 납기{" "}
                            {cl.dueDate})
                          </div>
                          {cl.document && (
                            <a
                              href={cl.document.downloadUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
                            >
                              <Download className="h-3 w-3" />
                              원문: {cl.document.fileName}
                            </a>
                          )}
                        </div>
                        {cl.editLogs.length > 0 && (
                          <div className="mt-1.5 space-y-0.5 border-t border-slate-200 pt-1.5 text-[11px] text-slate-600">
                            {cl.editLogs.map((el) => (
                              <div key={el.id}>
                                [변경] {el.field}: {el.beforeValue ?? "-"} →{" "}
                                <strong>{el.afterValue ?? "-"}</strong> ({el.reason} ·{" "}
                                {el.editedBy}, {kstDateTime(el.editedAt)})
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 3. 고정 BOM · 소요량 스냅숏 */}
              <div className="rounded-xl border border-slate-200 p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-bold text-slate-900">
                    2. 적용 BOM · 소요량 스냅숏 ({trace.bomAndRequirements.lines.length}종)
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    스냅숏 이력 {trace.bomAndRequirements.snapshotHistoryCount}건
                    {trace.bomAndRequirements.fixedAt
                      ? ` · 고정 ${kstDateTime(trace.bomAndRequirements.fixedAt)}`
                      : ""}
                  </span>
                </div>
                {trace.bomAndRequirements.lines.length === 0 ? (
                  <div className="text-slate-400">확정된 소요량 스냅숏이 없습니다.</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {trace.bomAndRequirements.lines.map((rl) => (
                      <span
                        key={`${rl.bomLineNo}-${rl.materialItemCode}`}
                        className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700"
                      >
                        {rl.materialItemCode}: {Number(rl.grossStockQty).toLocaleString("ko-KR")}{" "}
                        {rl.stockUnit}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* 4. 부자재 발주 · 실입고 · 정산/지급 독립 상태 */}
              <div className="rounded-xl border border-slate-200 p-3.5">
                <div className="mb-2 font-bold text-slate-900">
                  3. 사급 부자재 발주 · 실입고(도착일/확인일) · 정산·지급 독립 상태 (
                  {trace.materialProcurementAndSettlement.length}건)
                </div>
                {trace.materialProcurementAndSettlement.length === 0 ? (
                  <div className="text-slate-400">연결된 사급 부자재 발주 내역이 없습니다.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-200 text-[11px]">
                      <thead className="bg-slate-50 font-semibold text-slate-600">
                        <tr>
                          <th className="px-2 py-1.5 text-left">발주번호 / 업체</th>
                          <th className="px-2 py-1.5 text-left">자재</th>
                          <th className="px-2 py-1.5 text-right">발주 / 실입고(수량 불변)</th>
                          <th className="px-2 py-1.5 text-left">실입고 이력 (도착일 / 확인일)</th>
                          <th className="px-2 py-1.5 text-left">정산·지급 상태 (금액 독립)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {trace.materialProcurementAndSettlement.map((mp) => {
                          const sb = SETTLEMENT_BADGE[mp.settlement.state];
                          return (
                            <tr key={mp.poLineId}>
                              <td className="px-2 py-1.5">
                                <div className="font-mono font-semibold text-slate-900">
                                  {mp.poNumber}
                                </div>
                                <div className="text-slate-500">{mp.vendorName}</div>
                              </td>
                              <td className="px-2 py-1.5">
                                <div className="font-medium text-slate-900">{mp.itemName}</div>
                                <div className="font-mono text-slate-500">
                                  {mp.materialItemCode ?? "-"}
                                </div>
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono">
                                {mp.orderedQty.toLocaleString("ko-KR")} /{" "}
                                <strong>{mp.receivedNetQty.toLocaleString("ko-KR")}</strong>{" "}
                                {mp.unit}
                              </td>
                              <td className="px-2 py-1.5">
                                {mp.receipts.length === 0 ? (
                                  <span className="text-slate-400">미입고</span>
                                ) : (
                                  mp.receipts.map((r) => (
                                    <div key={r.id} className="font-mono text-[10px] text-slate-600">
                                      {r.qty.toLocaleString("ko-KR")} (도착 {r.arrivedDate ?? "-"} /
                                      확인 {r.receiptDate})
                                    </div>
                                  ))
                                )}
                              </td>
                              <td className="px-2 py-1.5">
                                <span
                                  className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold ${sb.cls}`}
                                >
                                  {sb.label}
                                </span>
                                <div className="mt-0.5 font-mono text-[10px] text-slate-600">
                                  정산 {mp.settlement.settledQty.toLocaleString("ko-KR")} {mp.unit}{" "}
                                  · {Number(mp.settlement.settledSupplyAmount).toLocaleString("ko-KR")}원
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* 5. 창고이동 · 생산완료 LOT · 검사 · 출하허가 · 출하 */}
              <div className="rounded-xl border border-slate-200 p-3.5">
                <div className="mb-2 font-bold text-slate-900">
                  4. 창고이동 ({trace.warehouseTransfers.length}건) · 생산실적 LOT · 출하 판정 · 출하 (
                  {trace.productionLotsAndShipments.completions.length}건)
                </div>
                {trace.productionLotsAndShipments.completions.length === 0 ? (
                  <div className="text-slate-400">등록된 생산완료 및 LOT 실적이 없습니다.</div>
                ) : (
                  <div className="space-y-2">
                    {trace.productionLotsAndShipments.completions.map((c) => {
                      const latestDec =
                        c.lot?.releaseDecisions[c.lot.releaseDecisions.length - 1] ?? null;
                      return (
                        <div
                          key={c.id}
                          className="rounded-lg border border-slate-100 bg-slate-50 p-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <strong>#{c.seq}차 완료:</strong>{" "}
                              {c.qty.toLocaleString("ko-KR")} EA (누적{" "}
                              {c.cumulativeQty.toLocaleString("ko-KR")} EA · {c.completedOn} ·{" "}
                              {c.enteredBy})
                              {c.lot && (
                                <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[11px] font-bold text-slate-900">
                                  LOT: {c.lot.lotNo}
                                </span>
                              )}
                            </div>
                            {latestDec ? (
                              <span className="rounded bg-emerald-100 px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-900">
                                판정: {latestDec.status} ({latestDec.decidedBy},{" "}
                                {kstDateTime(latestDec.decidedAt)})
                              </span>
                            ) : (
                              <span className="rounded bg-slate-200 px-2 py-0.5 text-[11px] text-slate-600">
                                출하 판정 전
                              </span>
                            )}
                          </div>
                          {c.lot && (c.lot.evidences.length > 0 || c.lot.shipments.length > 0) && (
                            <div className="mt-1.5 flex flex-wrap gap-3 text-[11px] text-slate-600">
                              {c.lot.evidences.map((ev) => (
                                <span key={ev.id} className="inline-flex items-center gap-1">
                                  <FileText className="h-3 w-3 text-indigo-600" />
                                  [{ev.type}] {ev.title}
                                </span>
                              ))}
                              {c.lot.shipments.map((sh) => (
                                <span key={sh.id} className="font-mono text-emerald-800">
                                  출하: {sh.customerName} {Number(sh.qty).toLocaleString("ko-KR")}{" "}
                                  {sh.unit} ({sh.shippedOn})
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
