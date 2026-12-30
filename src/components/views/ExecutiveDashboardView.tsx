"use client";

import React from "react";
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  CheckCircle2,
  Factory,
  FileSpreadsheet,
  ShoppingCart,
} from "lucide-react";
import type { NavKey } from "../layout/WettrustAppShell";

interface Props {
  yearMonth: string | null;
  matchedVendors: number;
  totalVendors: number;
  totalHometax: number;
  poCount: number;
  overdueCount: number;
  bomTotal: number;
  bomEffective: number;
  prodOrderCount: number;
  pendingPostings: number;
  openIssues: number;
  onNavigate: (key: NavKey) => void;
}

const ROADMAP = [
  { rank: 1, name: "매입 마감 프로그램", desc: "발주서·거래명세서·3자 대사(사업자번호 불일치 차단)·ERP 기안", status: "완료", nav: "purch-closing" as NavKey },
  { rank: 2, name: "사급 부자재 · BOM · MRP", desc: "BOM 즉시적용 · 발주요청서 PDF 자동입력 · MRP 네팅 · ECOUNT 23열 발주서", status: "운영중", nav: "prod-orders" as NavKey },
  { rank: 3, name: "세종→제조소 창고이동", desc: "세종 보관재고 이동 지시 + ECOUNT 13열 창고이동 엑셀", status: "운영 검증 전", nav: "logi-transfer" as NavKey },
  { rank: 4, name: "월말 재고 대조", desc: "ECOUNT vs 제조소(뉴앤뉴·다이아제약) 기준월 스냅숏 대조 · 중복 차단", status: "운영 검증 전", nav: "logi-stock-diff" as NavKey },
  { rank: 5, name: "시장출하 판정 · LOT 추적 (WP-08A)", desc: "COA 증빙 필수 PASS · 출하 허가/취소 통보 · 무판정 사건 · DB 불변 트리거", status: "운영 검증 전", nav: "qa-pending" as NavKey },
  { rank: 6, name: "출하 조회 · 판매전표 대사 (WP-07)", desc: "거래처코드 통합 집계 · LOT별 출하량(반품 수기 병행) · ECOUNT 27열 판매출고 및 대사", status: "운영 검증 전", nav: "logi-shipments" as NavKey },
  { rank: 7, name: "모의회수 · 실제회수 · 품질사건 (WP-09)", desc: "LOT 기준 1차 거래처 회수(소요시간·추적완료율·연락가능여부·범위한계) · 불변 기록", status: "운영 검증 전", nav: "qa-pending" as NavKey },
  { rank: 8, name: "생산 납기 관리", desc: "생산 일정·지연·자재 미입고 알림", status: "부분 연동", nav: "prod-delays" as NavKey },
  { rank: 9, name: "NAS 문서 검색", desc: "품목코드 기반 규격서·BOM 문서 조회", status: "부분 연동", nav: "docs-search" as NavKey },
  { rank: 10, name: "매출보고", desc: "국가별·거래처별·제품별 자동 집계", status: "예정", nav: "sales-report" as NavKey },
  { rank: 11, name: "수출서류 생성", desc: "Invoice · Packing List 자동 작성", status: "예정", nav: "export-invoice" as NavKey },
];

export function ExecutiveDashboardView(props: Props) {
  return (
    <div className="space-y-6">
      {/* Top KPI Cards */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => props.onNavigate("purch-closing")}
          className="rounded-xl border border-slate-200 bg-white p-4 text-left shadow-xs transition hover:border-indigo-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">
              {props.yearMonth ? `${props.yearMonth} 매입 마감 (VAT포함)` : "매입 마감 (회차 미선택)"}
            </span>
            <FileSpreadsheet className="h-4 w-4 text-indigo-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {Math.round(props.totalHometax).toLocaleString("ko-KR")}원
          </p>
          <p className="mt-1 text-xs text-emerald-700">
            3자 대사 일치 {props.matchedVendors} / {props.totalVendors}곳
          </p>
        </button>

        <button
          type="button"
          onClick={() => props.onNavigate("prod-orders")}
          className="rounded-xl border border-slate-200 bg-white p-4 text-left shadow-xs transition hover:border-violet-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">BOM · 생산발주 현황</span>
            <Factory className="h-4 w-4 text-violet-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {props.bomTotal}종 <span className="text-sm font-medium text-slate-500">BOM</span>
          </p>
          <p className="mt-1 text-xs text-slate-600">
            적용중 {props.bomEffective}종 · 생산발주 {props.prodOrderCount}건
          </p>
        </button>

        <button
          type="button"
          onClick={() => props.onNavigate("purch-orders")}
          className="rounded-xl border border-slate-200 bg-white p-4 text-left shadow-xs transition hover:border-indigo-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">부자재 발주 · 주간 미납</span>
            <ShoppingCart className="h-4 w-4 text-sky-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">{props.poCount}건</p>
          <p className={`mt-1 text-xs ${props.overdueCount > 0 ? "text-rose-600 font-semibold" : "text-slate-500"}`}>
            요청일 +14일 경과 미납 {props.overdueCount}건
          </p>
        </button>

        <button
          type="button"
          onClick={() => props.onNavigate("purch-consigned")}
          className="rounded-xl border border-slate-200 bg-white p-4 text-left shadow-xs transition hover:border-amber-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">WT 사급재고 차감 · 예외</span>
            <Boxes className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {props.pendingPostings}건 <span className="text-sm font-medium text-slate-500">차감 대기</span>
          </p>
          <p className={`mt-1 text-xs ${props.openIssues > 0 ? "text-rose-600 font-semibold" : "text-emerald-700"}`}>
            재고 차이·음수재고 알림 {props.openIssues}건
          </p>
        </button>
      </section>

      {/* Logistics Flow Banner */}
      <section className="rounded-xl border border-indigo-100 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-bold text-slate-900">Wettrust 목표 물류·시스템 운영 구조</h2>
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-xs font-bold text-indigo-700">1. 부자재 직납 · 제조소 생산</p>
            <p className="mt-1 text-xs text-slate-600">
              부자재 업체 → 뉴앤뉴 / 다이아제약 직납 → 생산 완료 후 고객·수출 직출하
            </p>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-xs font-bold text-violet-700">2. 세종 창고 (기존 재고 보관)</p>
            <p className="mt-1 text-xs text-slate-600">
              파이온텍 이관 재고 보관, 필요 시 뉴앤뉴·다이아제약으로 불출(창고이동)
            </p>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-xs font-bold text-emerald-700">3. 시스템 역할 분리 원칙</p>
            <p className="mt-1 text-xs text-slate-600">
              ECOUNT(수량·금액 원본) · SCM 화면(진행상태·대조·변환) · NAS(승인문서 원본)
            </p>
          </div>
        </div>
      </section>

      {/* Automation Roadmap Matrix */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-100 px-5 py-3.5">
          <h2 className="text-sm font-bold text-slate-900">업무 자동화 단계별 통합 현황</h2>
        </div>
        <div className="divide-y divide-slate-100">
          {ROADMAP.map((item) => (
            <div
              key={item.rank}
              className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 hover:bg-slate-50/70"
            >
              <div className="flex items-center gap-3">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-100 text-xs font-bold text-slate-700">
                  {item.rank}
                </span>
                <div>
                  <p className="text-xs font-bold text-slate-900">{item.name}</p>
                  <p className="text-[11px] text-slate-500">{item.desc}</p>
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    item.status === "완료" || item.status === "운영중"
                      ? "bg-emerald-100 text-emerald-800"
                      : item.status === "부분 연동"
                        ? "bg-sky-100 text-sky-800"
                        : item.status === "다음 우선"
                          ? "bg-amber-100 text-amber-800"
                          : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {item.status === "완료" || item.status === "운영중" ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : item.status === "다음 우선" ? (
                    <AlertTriangle className="h-3 w-3" />
                  ) : null}
                  {item.status}
                </span>
                <button
                  type="button"
                  onClick={() => props.onNavigate(item.nav)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-indigo-300 hover:text-indigo-700"
                >
                  이동
                  <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
