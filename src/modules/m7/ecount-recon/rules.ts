import { normalizeLotNo, parseEcountTraceKey } from "@/modules/m7/release";

/**
 * WP-07: 출하 조회 · LOT별 출하량 · ECOUNT 판매전표 대사 순수 규칙 (Prisma/pg import 금지)
 */

export const RETURNS_EXCLUDED_NOTE = "반품 미반영(수기 대장 참조)";

export type SalesReconStatus =
  | "MATCHED"
  | "NOT_EXPORTED"
  | "UNREFLECTED"
  | "PARTIAL"
  | "OVER_REFLECTED"
  | "AMOUNT_MISMATCH"
  | "REVIEW_REQUIRED"
  | "ERP_ONLY";

export interface EcountSalesParsedRow {
  rowIndex: number;
  slipNo: string;
  seqNo: string;
  slipKey: string;
  shipDate: string;
  customerCode: string | null;
  customerName: string;
  itemCode: string;
  lotNo: string | null;
  qty: number;
  unitPrice: number | null;
  supplyAmount: bigint | null;
  vatAmount: bigint | null;
  totalAmount: bigint | null;
  remark: string;
  traceKey: string | null;
}

export interface EcountSalesParseResult {
  rows: EcountSalesParsedRow[];
  duplicateRowsSkipped: number;
}

export interface ExportedAmountSnapshot {
  supplyAmount: bigint | null;
  vatAmount: bigint | null;
  totalAmount: bigint | null;
}

export interface ShipmentLineReconTarget {
  shipmentLineId: string;
  batchId: string;
  manufacturerCode: string;
  shipDate: string;
  customerCode: string | null;
  customerName: string;
  itemCode: string;
  itemName: string;
  lotNo: string | null;
  shippedQty: number;
  exportCount: number;
  traceKeys: string[];
  /** P2-6: 추적 키별 최초 발급 금액 스냅숏 (재다운로드로 덮어쓰지 않음) */
  expectedByTraceKey?: Record<string, ExportedAmountSnapshot>;
  expectedSupply: bigint | null;
  expectedVat: bigint | null;
  expectedTotal: bigint | null;
}

export interface SalesReconLineResult {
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
  expectedSupply: bigint | null;
  erpSupply: bigint | null;
  expectedVat: bigint | null;
  erpVat: bigint | null;
  expectedTotal: bigint | null;
  erpTotal: bigint | null;
  amountDiff: bigint;
  status: SalesReconStatus;
  note: string;
}

/** 화면에 보여 줄 금액 차이(ERP - 예상). 비교할 금액이 없으면 0원으로 보이지 않게 null을 돌려줍니다. */
export function displayAmountDiff(
  line: Pick<SalesReconLineResult, "amountDiff" | "expectedTotal" | "erpTotal"> & { status: string },
): bigint | null {
  if (line.amountDiff !== 0n) return line.amountDiff;
  const erpTotal = line.status === "UNREFLECTED" ? 0n : line.erpTotal;
  return line.expectedTotal === null || erpTotal === null ? null : erpTotal - line.expectedTotal;
}

function normHeader(v: unknown): string {
  return String(v ?? "").replace(/\s+/g, "").trim().toLowerCase();
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object" && "result" in (v as Record<string, unknown>)) {
    return cellText((v as { result: unknown }).result);
  }
  return String(v).trim();
}

function parseDateStr(v: unknown, fallbackYear?: number | null): string {
  const s = cellText(v);
  const m = s.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  // 실제 ECOUNT 판매현황내역의 '11/01' (MM/DD) 형식: 상단 기간 헤더의 연도와 결합
  if (fallbackYear) {
    const md = s.match(/^(\d{1,2})[-./](\d{1,2})$/);
    if (md) {
      return `${fallbackYear}-${md[1].padStart(2, "0")}-${md[2].padStart(2, "0")}`;
    }
  }
  return "";
}

function extractReportYear(grid: unknown[][], headerIdx: number): number | null {
  for (let i = 0; i < headerIdx; i++) {
    for (const cell of grid[i] ?? []) {
      const m = cellText(cell).match(/(20\d{2})[-./]\d{1,2}[-./]\d{1,2}/);
      if (m) return Number(m[1]);
    }
  }
  return null;
}

function parseNum(v: unknown): number | null {
  const s = cellText(v).replace(/,/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * P1-3(일자-No. 전표식별자 + 파일 내 중복 행 제거) · P1-4(외화공급가액 오인 방지)
 */
export function parseEcountSalesGridWithMeta(grid: unknown[][]): EcountSalesParseResult {
  const headerIdx = grid.findIndex(
    (r) =>
      r.some((c) => /품목코드|품번/.test(normHeader(c))) &&
      r.some((c) => /수량|pack/.test(normHeader(c)))
  );
  if (headerIdx < 0) {
    throw new Error("ECOUNT 판매현황 헤더(품목코드, 수량/PACK)를 찾을 수 없습니다.");
  }

  const header = grid[headerIdx].map(normHeader);
  const reportYear = extractReportYear(grid, headerIdx);

  // P1-3: 일자-No.를 전표 식별자(slipCol)로 명시 인식
  const dateNoCol = header.findIndex((h) => /^일자-?no\.?$|^전표일자-?no\.?$/.test(h));
  const dateCol =
    header.findIndex((h) => /^일자$|^전표일$|^출하일$|^판매일$/.test(h)) >= 0
      ? header.findIndex((h) => /^일자$|^전표일$|^출하일$|^판매일$/.test(h))
      : dateNoCol >= 0
        ? dateNoCol
        : header.findIndex((h) => /일자|전표일|출하일|판매일/.test(h));
  const slipCol =
    dateNoCol >= 0
      ? dateNoCol
      : header.findIndex((h) => /전표번호|전표no/.test(h));
  const seqCol = header.findIndex((h) => /^순번$|^행번$|^no\.?$/.test(h));

  const custCodeCol = header.findIndex((h) => /^거래처$|^거래처코드$/.test(h));
  // 실제 ECOUNT 판매현황내역은 '판매처' 열을 사용
  const custNameCol = header.findIndex((h) => /거래처명|고객명|판매처/.test(h));
  const itemCodeCol = header.findIndex((h) => /품목코드|품번/.test(h));
  const qtyCol = header.findIndex((h) => /^수량$|^pack$/.test(h) || /수량|pack/.test(h));
  const unitPriceCol = header.findIndex((h) => /^단가$/.test(h) || (/단가/.test(h) && !/외화/.test(h)));

  // P1-4: 외화공급가액 제외하고 원화 공급가액만 정확히 매칭
  const exactSupplyCol = header.findIndex((h) => /^공급가액$|^공급가$/.test(h));
  const supplyCol =
    exactSupplyCol >= 0
      ? exactSupplyCol
      : header.findIndex((h) => /공급가액/.test(h) && !/외화/.test(h));

  const vatCol = header.findIndex((h) => /^부가세$|^세액$/.test(h) || (/부가세|세액/.test(h) && !/외화/.test(h)));
  const totalCol = header.findIndex((h) => (/^합계$|금액합계|합계금액|총액/.test(h)) && !/외화/.test(h));
  const lotCol = header.findIndex((h) => /udi코드|로트|lot|시리얼/.test(h));
  const remarkCol = header.findIndex((h) => /비고|적요/.test(h));

  const rows: EcountSalesParsedRow[] = [];
  const seenRowKeys = new Set<string>();
  let duplicateRowsSkipped = 0;

  for (let i = headerIdx + 1; i < grid.length; i++) {
    const r = grid[i];
    const firstCell = cellText(r[0]);
    // 100행마다 반복되는 ECOUNT 페이지 헤더·출력시각·회사명·월계('11 계')·총합계 행 스킵
    if (
      /합계|소계|총계|^\d{1,2}\s*계$|^회사명|^일자$/.test(firstCell)
    ) {
      continue;
    }
    const itemCode = itemCodeCol >= 0 ? cellText(r[itemCodeCol]) : "";
    if (!itemCode || /^품목코드$|^품번$|합계|소계|총계/.test(itemCode)) continue;
    const qty = qtyCol >= 0 ? parseNum(r[qtyCol]) : null;
    if (qty === null || qty === 0) continue;

    const slipNo = slipCol >= 0 ? cellText(r[slipCol]) : "";
    const seqNo = seqCol >= 0 ? cellText(r[seqCol]) : "";
    const shipDate =
      (dateCol >= 0 ? parseDateStr(r[dateCol], reportYear) : "") ||
      (slipNo ? parseDateStr(slipNo, reportYear) : "");
    const customerCode = custCodeCol >= 0 ? cellText(r[custCodeCol]) || null : null;
    const customerName =
      (custNameCol >= 0 ? cellText(r[custNameCol]) : "") || customerCode || "미상";
    const unitPrice = unitPriceCol >= 0 ? parseNum(r[unitPriceCol]) : null;
    const supplyNum = supplyCol >= 0 ? parseNum(r[supplyCol]) : null;
    const vatNum = vatCol >= 0 ? parseNum(r[vatCol]) : null;
    const totalNum = totalCol >= 0 ? parseNum(r[totalCol]) : null;
    const lotNo = lotCol >= 0 ? cellText(r[lotCol]) || null : null;

    const remark = remarkCol >= 0 ? cellText(r[remarkCol]) : "";
    let parsedTrace = parseEcountTraceKey(remark);
    if (!parsedTrace) {
      for (const cell of r) {
        const hit = parseEcountTraceKey(cellText(cell));
        if (hit) {
          parsedTrace = hit;
          break;
        }
      }
    }

    const supplyAmount = supplyNum !== null ? BigInt(Math.round(supplyNum)) : null;
    const vatAmount = vatNum !== null ? BigInt(Math.round(vatNum)) : null;
    const totalAmount =
      totalNum !== null
        ? BigInt(Math.round(totalNum))
        : supplyAmount !== null && vatAmount !== null
          ? supplyAmount + vatAmount
          : null;

    // P1-3: 전표 식별자(일자-No./전표번호)가 있을 때만 동일 전표 행 중복을 제거한다.
    // (기본 판매현황내역처럼 일자-No.가 없는 양식에서는 같은 날 동일 고객·품목 2건이 별개 전표일 수 있으므로 유지)
    if (slipNo) {
      const dedupKey = `SLIP:${slipNo}|${seqNo}|${itemCode.toUpperCase()}|${qty}|${parsedTrace?.raw ?? ""}`;
      if (seenRowKeys.has(dedupKey)) {
        duplicateRowsSkipped += 1;
        continue;
      }
      seenRowKeys.add(dedupKey);
    }

    rows.push({
      rowIndex: i + 1,
      slipNo,
      seqNo,
      slipKey: slipNo ? `${slipNo}${seqNo ? `#${seqNo}` : ""}` : `${shipDate}|${itemCode}|${i + 1}`,
      shipDate,
      customerCode,
      customerName,
      itemCode,
      lotNo,
      qty,
      unitPrice,
      supplyAmount,
      vatAmount,
      totalAmount,
      remark,
      traceKey: parsedTrace?.raw ?? null,
    });
  }

  return { rows, duplicateRowsSkipped };
}

export function parseEcountSalesGrid(grid: unknown[][]): EcountSalesParsedRow[] {
  return parseEcountSalesGridWithMeta(grid).rows;
}

/**
 * WP-07 원출하 행 기준 판매전표 대사:
 * - P1-1: 추적 키 일치 시 품목·거래처 충돌 -> REVIEW_REQUIRED ("확인 대기")
 * - P1-2: 기간 필터(periodFrom~periodTo) + 엑셀 미생성 출하 -> NOT_EXPORTED 분리
 * - R-4 / AC-09: ERP 합계 > 출하 수량 -> OVER_REFLECTED (초과 차이)
 * - R-6: 0원 오차 금액 대사
 * - P2-6: ERP 전표의 추적 키에 해당하는 엑셀 생성 이력 금액 기준 사용
 */
export function reconcileShipmentVsEcountSales(params: {
  shipmentLines: ShipmentLineReconTarget[];
  erpRows: EcountSalesParsedRow[];
  periodFrom?: string | null;
  periodTo?: string | null;
}): {
  lines: SalesReconLineResult[];
  summary: {
    totalErpRows: number;
    matchedCount: number;
    notExportedCount: number;
    unreflectedCount: number;
    partialCount: number;
    overReflectedCount: number;
    amountMismatchCount: number;
    reviewRequiredCount: number;
    erpOnlyCount: number;
  };
} {
  // P1-2: 기간이 지정되면 해당 기간 안의 출하만 미반영/미생성 검사 대상으로 삼는다.
  const scopedShipments = params.shipmentLines.filter((sl) => {
    if (params.periodFrom && sl.shipDate < params.periodFrom) return false;
    if (params.periodTo && sl.shipDate > params.periodTo) return false;
    return true;
  });

  // Lookup map includes ALL shipmentLines for traceKey matching even if outside period
  const byTraceKey = new Map<string, ShipmentLineReconTarget>();
  const byFallbackKey = new Map<string, ShipmentLineReconTarget[]>();

  for (const sl of params.shipmentLines) {
    for (const tk of sl.traceKeys) {
      byTraceKey.set(tk, sl);
    }
    const fbKey = [
      (sl.customerCode ?? "").trim().toUpperCase(),
      sl.itemCode.trim().toUpperCase(),
      sl.lotNo ? normalizeLotNo(sl.lotNo) : "",
      sl.shipDate,
    ].join("|");
    const arr = byFallbackKey.get(fbKey) ?? [];
    arr.push(sl);
    byFallbackKey.set(fbKey, arr);
  }

  const erpByShipmentLineId = new Map<string, EcountSalesParsedRow[]>();
  const reviewRequiredRows: SalesReconLineResult[] = [];
  const erpOnlyRows: EcountSalesParsedRow[] = [];
  const matchedOutOfPeriodIds = new Set<string>();

  for (const erp of params.erpRows) {
    let target: ShipmentLineReconTarget | undefined;
    let matchedByTraceKey = false;
    if (erp.traceKey) {
      target = byTraceKey.get(erp.traceKey);
      matchedByTraceKey = Boolean(target);
    }

    // P1-1: 추적 키가 일치하더라도 품목 또는 거래처코드가 충돌하면 REVIEW_REQUIRED("확인 대기")로 분리!
    if (target && matchedByTraceKey) {
      const itemMismatch =
        erp.itemCode.trim().toUpperCase() !== target.itemCode.trim().toUpperCase();
      const custMismatch =
        Boolean(erp.customerCode?.trim()) &&
        Boolean(target.customerCode?.trim()) &&
        erp.customerCode!.trim().toUpperCase() !==
          target.customerCode!.trim().toUpperCase();

      if (itemMismatch || custMismatch) {
        const reasons: string[] = [];
        if (itemMismatch) {
          reasons.push(`품목 불일치(SCM ${target.itemCode} vs ERP ${erp.itemCode})`);
        }
        if (custMismatch) {
          reasons.push(
            `거래처코드 불일치(SCM ${target.customerCode} vs ERP ${erp.customerCode})`
          );
        }
        reviewRequiredRows.push({
          shipmentLineId: target.shipmentLineId,
          traceKey: erp.traceKey,
          customerCode: erp.customerCode,
          customerName: erp.customerName,
          itemCode: erp.itemCode,
          lotNo: erp.lotNo,
          shipDate: erp.shipDate || target.shipDate,
          shippedQty: target.shippedQty,
          erpQty: erp.qty,
          qtyDiff: Number((erp.qty - target.shippedQty).toFixed(3)),
          expectedSupply: target.expectedSupply,
          erpSupply: erp.supplyAmount,
          expectedVat: target.expectedVat,
          erpVat: erp.vatAmount,
          expectedTotal: target.expectedTotal,
          erpTotal: erp.totalAmount,
          amountDiff: 0n,
          status: "REVIEW_REQUIRED",
          note: `확인 대기: 추적 키 일치하나 ${reasons.join(", ")}`,
        });
        continue;
      }
    }

    if (!target) {
      const fbKey = [
        (erp.customerCode ?? "").trim().toUpperCase(),
        erp.itemCode.trim().toUpperCase(),
        erp.lotNo ? normalizeLotNo(erp.lotNo) : "",
        erp.shipDate,
      ].join("|");
      const candidates = byFallbackKey.get(fbKey);
      if (candidates && candidates.length === 1) {
        target = candidates[0];
      }
    }

    if (target) {
      const list = erpByShipmentLineId.get(target.shipmentLineId) ?? [];
      list.push(erp);
      erpByShipmentLineId.set(target.shipmentLineId, list);
      if (!scopedShipments.some((s) => s.shipmentLineId === target!.shipmentLineId)) {
        matchedOutOfPeriodIds.add(target.shipmentLineId);
      }
    } else {
      erpOnlyRows.push(erp);
    }
  }

  // Evaluate all in-period shipments + any out-of-period shipment that actually appeared in ERP
  const evaluationShipments = [
    ...scopedShipments,
    ...params.shipmentLines.filter((s) => matchedOutOfPeriodIds.has(s.shipmentLineId)),
  ];

  const results: SalesReconLineResult[] = [...reviewRequiredRows];

  for (const sl of evaluationShipments) {
    const matchedErp = erpByShipmentLineId.get(sl.shipmentLineId) ?? [];
    const erpQty = matchedErp.reduce((s, r) => s + r.qty, 0);
    const qtyDiff = Number((erpQty - sl.shippedQty).toFixed(3));

    const hasErpSupply = matchedErp.some((r) => r.supplyAmount !== null);
    const hasErpVat = matchedErp.some((r) => r.vatAmount !== null);
    const hasErpTotal = matchedErp.some((r) => r.totalAmount !== null);

    const erpSupply = hasErpSupply
      ? matchedErp.reduce((s, r) => s + (r.supplyAmount ?? 0n), 0n)
      : null;
    const erpVat = hasErpVat
      ? matchedErp.reduce((s, r) => s + (r.vatAmount ?? 0n), 0n)
      : null;
    const erpTotal = hasErpTotal
      ? matchedErp.reduce((s, r) => s + (r.totalAmount ?? 0n), 0n)
      : null;

    // P2-6: ERP 전표에 찍힌 추적 키와 일치하는 엑셀 생성 이력의 금액을 기준 금액으로 사용
    const matchedTraceKey = matchedErp.find((r) => r.traceKey)?.traceKey ?? null;
    const traceSnapshot =
      matchedTraceKey && sl.expectedByTraceKey
        ? sl.expectedByTraceKey[matchedTraceKey]
        : undefined;
    const expectedSupply = traceSnapshot ? traceSnapshot.supplyAmount : sl.expectedSupply;
    const expectedVat = traceSnapshot ? traceSnapshot.vatAmount : sl.expectedVat;
    const expectedTotal = traceSnapshot ? traceSnapshot.totalAmount : sl.expectedTotal;

    let status: SalesReconStatus;
    let amountDiff = 0n;
    let note = "";

    if (matchedErp.length === 0 || erpQty === 0) {
      if (sl.exportCount === 0) {
        // P1-2: 판매입력 엑셀을 아직 만들지 않은 출하는 ECOUNT 미반영과 분리
        status = "NOT_EXPORTED";
        note = "판매입력 엑셀 미생성 (ECOUNT 미전송)";
      } else {
        status = "UNREFLECTED";
        note = "ECOUNT 판매전표 미반영";
      }
    } else if (qtyDiff > 0.0005) {
      status = "OVER_REFLECTED";
      note = `초과 차이 +${qtyDiff.toLocaleString("ko-KR")} EA (ERP ${erpQty.toLocaleString("ko-KR")} > 출하 ${sl.shippedQty.toLocaleString("ko-KR")})`;
    } else if (qtyDiff < -0.0005) {
      status = "PARTIAL";
      note = `부분 반영 ${qtyDiff.toLocaleString("ko-KR")} EA (ERP ${erpQty.toLocaleString("ko-KR")} < 출하 ${sl.shippedQty.toLocaleString("ko-KR")})`;
    } else {
      // 수량 일치 -> R-6: 금액 대사 (허용 오차 0원). ERP 금액이 빈칸이면 금액 비교 생략(수량 일치).
      const supplyDiff =
        expectedSupply !== null && erpSupply !== null
          ? erpSupply - expectedSupply
          : 0n;
      const vatDiff =
        expectedVat !== null && erpVat !== null
          ? erpVat - expectedVat
          : 0n;
      const totalDiff =
        expectedTotal !== null && erpTotal !== null
          ? erpTotal - expectedTotal
          : supplyDiff + vatDiff;

      if (supplyDiff !== 0n || vatDiff !== 0n || totalDiff !== 0n) {
        status = "AMOUNT_MISMATCH";
        amountDiff = totalDiff !== 0n ? totalDiff : supplyDiff + vatDiff;
        note = `금액 불일치 (차이 ${amountDiff.toLocaleString("ko-KR")}원, 허용오차 0원)`;
      } else {
        status = "MATCHED";
        note =
          erpSupply === null && erpTotal === null
            ? "수량 일치 (ERP 금액 공란)"
            : "수량·금액 일치";
      }
    }

    results.push({
      shipmentLineId: sl.shipmentLineId,
      traceKey: matchedTraceKey ?? sl.traceKeys[0] ?? null,
      customerCode: sl.customerCode,
      customerName: sl.customerName,
      itemCode: sl.itemCode,
      lotNo: sl.lotNo,
      shipDate: sl.shipDate,
      shippedQty: sl.shippedQty,
      erpQty,
      qtyDiff,
      expectedSupply,
      erpSupply,
      expectedVat,
      erpVat,
      expectedTotal,
      erpTotal,
      amountDiff,
      status,
      note,
    });
  }

  for (const erp of erpOnlyRows) {
    results.push({
      shipmentLineId: null,
      traceKey: erp.traceKey,
      customerCode: erp.customerCode,
      customerName: erp.customerName,
      itemCode: erp.itemCode,
      lotNo: erp.lotNo,
      shipDate: erp.shipDate,
      shippedQty: 0,
      erpQty: erp.qty,
      qtyDiff: erp.qty,
      expectedSupply: null,
      erpSupply: erp.supplyAmount,
      expectedVat: null,
      erpVat: erp.vatAmount,
      expectedTotal: null,
      erpTotal: erp.totalAmount,
      amountDiff: erp.totalAmount ?? 0n,
      status: "ERP_ONLY",
      note:
        erp.qty < 0
          ? "음수 수량(반품/취소) ECOUNT 단독 전표"
          : "SCM 원출하 행 미매칭 (ECOUNT 단독 전표)",
    });
  }

  return {
    lines: results,
    summary: {
      totalErpRows: params.erpRows.length,
      matchedCount: results.filter((r) => r.status === "MATCHED").length,
      notExportedCount: results.filter((r) => r.status === "NOT_EXPORTED").length,
      unreflectedCount: results.filter((r) => r.status === "UNREFLECTED").length,
      partialCount: results.filter((r) => r.status === "PARTIAL").length,
      overReflectedCount: results.filter((r) => r.status === "OVER_REFLECTED").length,
      amountMismatchCount: results.filter((r) => r.status === "AMOUNT_MISMATCH").length,
      reviewRequiredCount: results.filter((r) => r.status === "REVIEW_REQUIRED").length,
      erpOnlyCount: results.filter((r) => r.status === "ERP_ONLY").length,
    },
  };
}

/**
 * R-1 / AC-12: 확정된 ECOUNT 거래처코드(customerCode) 기준으로 고객별 집계.
 */
export function aggregateShipmentsByCustomer(
  lines: Array<{
    customerCode: string | null;
    customerName: string;
    shippedQty: number;
    lineCount?: number;
  }>
) {
  const buckets = new Map<
    string,
    {
      customerKey: string;
      customerCode: string | null;
      customerNames: Set<string>;
      lineCount: number;
      totalShippedQty: number;
    }
  >();

  for (const l of lines) {
    const code = l.customerCode?.trim() || null;
    const key = code
      ? `CODE:${code}`
      : `NAME:${l.customerName.replace(/㈜|\(주\)|주식회사|\s+/g, "").toLowerCase()}`;
    const cur = buckets.get(key) ?? {
      customerKey: key,
      customerCode: code,
      customerNames: new Set<string>(),
      lineCount: 0,
      totalShippedQty: 0,
    };
    cur.customerNames.add(l.customerName.trim());
    cur.lineCount += l.lineCount ?? 1;
    cur.totalShippedQty += l.shippedQty;
    buckets.set(key, cur);
  }

  return [...buckets.values()].map((b) => ({
    customerKey: b.customerKey,
    customerCode: b.customerCode,
    customerName: [...b.customerNames][0] ?? "",
    customerNameAliases: [...b.customerNames],
    lineCount: b.lineCount,
    totalShippedQty: b.totalShippedQty,
  }));
}

/**
 * AC-08: LOT별 출하량 집계 (수기 반품대장 병행 기간 안내 포함)
 */
export function aggregateShipmentsByLot(
  lines: Array<{
    manufacturerCode: string;
    itemCode: string;
    lotNo: string | null;
    shippedQty: number;
  }>
) {
  const buckets = new Map<
    string,
    {
      manufacturerCode: string;
      itemCode: string;
      lotNo: string;
      lineCount: number;
      totalShippedQty: number;
    }
  >();

  for (const l of lines) {
    const normLot = l.lotNo ? normalizeLotNo(l.lotNo) : "(LOT 미연결)";
    const key = `${l.manufacturerCode}|${l.itemCode}|${normLot}`;
    const cur = buckets.get(key) ?? {
      manufacturerCode: l.manufacturerCode,
      itemCode: l.itemCode,
      lotNo: normLot,
      lineCount: 0,
      totalShippedQty: 0,
    };
    cur.lineCount += 1;
    cur.totalShippedQty += l.shippedQty;
    buckets.set(key, cur);
  }

  return [...buckets.values()].map((b) => ({
    ...b,
    returnsExcludedNote: RETURNS_EXCLUDED_NOTE,
  }));
}
