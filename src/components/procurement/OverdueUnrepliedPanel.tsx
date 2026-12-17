"use client";

import React from "react";
import { Clock, RefreshCw } from "lucide-react";
import type { OverdueOrderView } from "./types";

export function OverdueUnrepliedPanel({
  overdue,
  referenceDate,
  onChangeReferenceDate,
  onRefresh,
}: {
  overdue: OverdueOrderView[];
  referenceDate: string;
  onChangeReferenceDate: (next: string) => void;
  onRefresh: () => void;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 p-4">
        <div className="flex items-start gap-2.5">
          <Clock className="mt-0.5 h-5 w-5 text-amber-600" />
          <div>
            <h3 className="text-sm font-bold text-amber-950">
              주간 미납 목록 (납기 요청일 + 14일 경과 미회신 발주)
            </h3>
            <p className="text-xs text-amber-800">
              업체 마감확인서 회신이 아직 확정되지 않고 요청일로부터 14일을 초과한 발주 라인을 자동 집계합니다.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs font-semibold text-amber-900">기준일</label>
          <input
            type="date"
            value={referenceDate}
            onChange={(e) => onChangeReferenceDate(e.target.value)}
            className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs"
          />
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            조회
          </button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
        <table className="min-w-full divide-y divide-slate-200 text-xs">
          <thead className="bg-slate-50 font-semibold text-slate-600">
            <tr>
              <th className="px-3 py-2.5 text-center">경과 / 초과</th>
              <th className="px-3 py-2.5 text-left">발주번호</th>
              <th className="px-3 py-2.5 text-left">업체명</th>
              <th className="px-3 py-2.5 text-left">품목명</th>
              <th className="px-3 py-2.5 text-left">납품처</th>
              <th className="px-3 py-2.5 text-center">사급</th>
              <th className="px-3 py-2.5 text-center">납기요청일</th>
              <th className="px-3 py-2.5 text-right">발주수량</th>
              <th className="px-3 py-2.5 text-right">미회신 잔량</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {overdue.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-10 text-center text-slate-400">
                  기준일({referenceDate}) 기준 요청일 + 14일 초과 미회신 발주가 없습니다.
                </td>
              </tr>
            ) : (
              overdue.map((item) => (
                <tr key={item.poLineId} className="hover:bg-rose-50/30">
                  <td className="px-3 py-2.5 text-center">
                    <span className="rounded-full bg-rose-100 px-2 py-0.5 font-mono text-[11px] font-bold text-rose-700">
                      D+{item.daysPastRequest} (초과 {item.overdueDays}일)
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono font-semibold text-indigo-700">
                    {item.poNumber}
                  </td>
                  <td className="px-3 py-2.5 font-medium text-slate-900">{item.vendorName}</td>
                  <td className="px-3 py-2.5 text-slate-800">{item.itemName}</td>
                  <td className="px-3 py-2.5 text-slate-700">{item.deliveryLocation || "-"}</td>
                  <td className="px-3 py-2.5 text-center">
                    {item.isConsigned ? (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                        사급
                      </span>
                    ) : (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                        일반
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center font-mono text-slate-600">
                    {item.requestedDeliveryDate}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    {item.orderQty.toLocaleString()} {item.unit}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono font-bold text-rose-700">
                    {item.remainingQty.toLocaleString()} {item.unit}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
