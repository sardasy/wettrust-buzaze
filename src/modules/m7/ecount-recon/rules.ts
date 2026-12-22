import { normalizeLotNo, parseEcountTraceKey } from "@/modules/m7/release";

/**
 * WP-07: 출하 조회 · LOT별 출하량 · ECOUNT 판매전표 대사 순수 규칙 (Prisma/pg import 금지)
 */

export const RETURNS_EXCLUDED_NOTE = "반품 미반영(수기 대장 참조)";

export type SalesReconStatus =
  | "MATCHED"
  | "UNREFLECTED"
  | "PARTIAL"
  | "OVER_REFLECTED"
  | "AMOUNT_MISMATCH"
  | "ERP_ONLY";

export interface EcountSalesParsedRow {
  rowIndex: number;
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

function parseDateStr(v: unknown): string {
  const s = cellText(v);
  const m = s.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  return s;
}

function parseNum(v: unknown): number | null {
  const s = cellText(v).replace(/,/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function parseEcountSalesGrid(grid: unknown[][]): EcountSalesParsedRow[] {
  const headerIdx = grid.findIndex(
    (r) =>
      r.some((c) => /품목코드|품번/.test(normHeader(c))) &&
      r.some((c) => /수량|pack/.test(normHeader(c)))
  );
  if (headerIdx < 0) {
    throw new Error("ECOUNT 판매현황 헤더(품목코드, 수량/PACK)를 찾을 수 없습니다.");
  }

  const header = grid[headerIdx].map(normHeader);
  const dateCol = header.findIndex((h) => /일자|전표일|출하일|판매일/.test(h));
  const slipCol = header.findIndex((h) => /전표번호|순번|no/.test(h) && h !== "일자-no.");
  const custCodeCol = header.findIndex((h) => /^거래처$|^거래처코드$/.test(h));
  const custNameCol = header.findIndex((h) => /거래처명|고객명/.test(h));
  const itemCodeCol = header.findIndex((h) => /품목코드|품번/.test(h));
  const qtyCol = header.findIndex((h) => /^수량$|^pack$/.test(h) || /수량|pack/.test(h));
  const unitPriceCol = header.findIndex((h) => /단가/.test(h));
  const supplyCol = header.findIndex((h) => /공급가액/.test(h));
  const vatCol = header.findIndex((h) => /부가세|세액/.test(h));
  const totalCol = header.findIndex((h) => /금액합계|합계금액|총액/.test(h));
  const lotCol = header.findIndex((h) => /udi코드|로트|lot|시리얼/.test(h));
  const remarkCol = header.findIndex((h) => /비고|적요/.test(h));

  const rows: EcountSalesParsedRow[] = [];
  for (let i = headerIdx + 1; i < grid.length; i++) {
    const r = grid[i];
    const itemCode = itemCodeCol >= 0 ? cellText(r[itemCodeCol]) : "";
    if (!itemCode || /합계|소계|총계/.test(itemCode)) continue;
    const qty = qtyCol >= 0 ? parseNum(r[qtyCol]) : null;
    if (qty === null || qty === 0) continue;

    const shipDate = dateCol >= 0 ? parseDateStr(r[dateCol]) : "";
    const slipNo = slipCol >= 0 ? cellText(r[slipCol]) : "";
    const customerCode = custCodeCol >= 0 ? cellText(r[custCodeCol]) || null : null;
    const customerName =
      (custNameCol >= 0 ? cellText(r[custNameCol]) : "") || customerCode || "미상";
    const unitPrice = unitPriceCol >= 0 ? parseNum(r[unitPriceCol]) : null;
    const supplyNum = supplyCol >= 0 ? parseNum(r[supplyCol]) : null;
    const vatNum = vatCol >= 0 ? parseNum(r[vatCol]) : null;
    const totalNum = totalCol >= 0 ? parseNum(r[totalCol]) : null;
    const lotNo = lotCol >= 0 ? cellText(r[lotCol]) || null : null;

    // Scan remark cell (and fallback across row) for SCM:{PO}:{LOT}:{lineKey}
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

    rows.push({
      rowIndex: i + 1,
      slipKey: `${shipDate}|${slipNo}|${itemCode}|${i + 1}`,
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

  return rows;
}

/**
 * R-4(초과차이) · R-6(0원 오차 금액대사) · 원출하 행 기준 판매전표 대사
 */
export function reconcileShipmentVsEcountSales(params: {
  shipmentLines: ShipmentLineReconTarget[];
  erpRows: EcountSalesParsedRow[];
}): {
  lines: SalesReconLineResult[];
  summary: {
    totalErpRows: number;
    matchedCount: number;
    unreflectedCount: number;
    partialCount: number;
    overReflectedCount: number;
    amountMismatchCount: number;
    erpOnlyCount: number;
  };
} {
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
  const erpOnlyRows: EcountSalesParsedRow[] = [];

  for (const erp of params.erpRows) {
    let target: ShipmentLineReconTarget | undefined;
    if (erp.traceKey) {
      target = byTraceKey.get(erp.traceKey);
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
    } else {
      erpOnlyRows.push(erp);
    }
  }

  const results: SalesReconLineResult[] = [];

  for (const sl of params.shipmentLines) {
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

    let status: SalesReconStatus;
    let amountDiff = 0n;
    let note = "";

    if (matchedErp.length === 0 || erpQty === 0) {
      status = "UNREFLECTED";
      note = "ECOUNT 판매전표 미반영";
    } else if (qtyDiff > 0.0005) {
      // R-4 / AC-09: 초과 반영은 '일치'가 아니라 OVER_REFLECTED (초과 차이)
      status = "OVER_REFLECTED";
      note = `초과 차이 +${qtyDiff.toLocaleString("ko-KR")} EA (ERP ${erpQty.toLocaleString("ko-KR")} > 출하 ${sl.shippedQty.toLocaleString("ko-KR")})`;
    } else if (qtyDiff < -0.0005) {
      status = "PARTIAL";
      note = `부분 반영 ${qtyDiff.toLocaleString("ko-KR")} EA (ERP ${erpQty.toLocaleString("ko-KR")} < 출하 ${sl.shippedQty.toLocaleString("ko-KR")})`;
    } else {
      // 수량 일치 -> R-6: 금액 대사 (허용 오차 0원)
      const supplyDiff =
        sl.expectedSupply !== null && erpSupply !== null
          ? erpSupply - sl.expectedSupply
          : 0n;
      const vatDiff =
        sl.expectedVat !== null && erpVat !== null
          ? erpVat - sl.expectedVat
          : 0n;
      const totalDiff =
        sl.expectedTotal !== null && erpTotal !== null
          ? erpTotal - sl.expectedTotal
          : supplyDiff + vatDiff;

      if (supplyDiff !== 0n || vatDiff !== 0n || totalDiff !== 0n) {
        status = "AMOUNT_MISMATCH";
        amountDiff = totalDiff !== 0n ? totalDiff : supplyDiff + vatDiff;
        note = `금액 불일치 (차이 ${amountDiff.toLocaleString("ko-KR")}원, 허용오차 0원)`;
      } else {
        status = "MATCHED";
        note = "수량·금액 일치";
      }
    }

    results.push({
      shipmentLineId: sl.shipmentLineId,
      traceKey: sl.traceKeys[0] ?? null,
      customerCode: sl.customerCode,
      customerName: sl.customerName,
      itemCode: sl.itemCode,
      lotNo: sl.lotNo,
      shipDate: sl.shipDate,
      shippedQty: sl.shippedQty,
      erpQty,
      qtyDiff,
      expectedSupply: sl.expectedSupply,
      erpSupply,
      expectedVat: sl.expectedVat,
      erpVat,
      expectedTotal: sl.expectedTotal,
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
      note: "SCM 원출하 행 미매칭 (ECOUNT 단독 전표)",
    });
  }

  return {
    lines: results,
    summary: {
      totalErpRows: params.erpRows.length,
      matchedCount: results.filter((r) => r.status === "MATCHED").length,
      unreflectedCount: results.filter((r) => r.status === "UNREFLECTED").length,
      partialCount: results.filter((r) => r.status === "PARTIAL").length,
      overReflectedCount: results.filter((r) => r.status === "OVER_REFLECTED").length,
      amountMismatchCount: results.filter((r) => r.status === "AMOUNT_MISMATCH").length,
      erpOnlyCount: results.filter((r) => r.status === "ERP_ONLY").length,
    },
  };
}

/**
 * R-1 / AC-12: 확정된 ECOUNT 거래처코드(customerCode) 기준으로 고객별 집계.
 * 이름 표기 차이("(주)A" vs "A")가 있어도 customerCode가 같으면 1건으로 합산.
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
