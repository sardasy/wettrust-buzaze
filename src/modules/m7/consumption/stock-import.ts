// ECOUNT 재고현황(창고별) 엑셀 → StockRow[]. 순수 함수: 세로형(창고 열) + 가로형 피벗(창고별 열) 모두 지원합니다.
import { dec } from "../shared/decimal";
import type { StockRow } from ".";

export type GridCell = string | number | boolean | Date | null | undefined;

export interface StockImportWarehouse {
  ecountWarehouseCode: string;
  name: string;
  code: string;
}

export interface StockImportResult {
  rows: StockRow[];
  skipped: { rowNumber: number; reason: string }[];
  omittedRows?: { rowNumber: number; itemCode: string; reason: string }[];
  headerRowNumber: number;
  usedDefaultWarehouse: boolean;
  detectedAsOfDate?: string;
  format?: "VERTICAL" | "PIVOT";
  mappedWarehouseColumns?: { header: string; warehouseCode: string }[];
  unmappedWarehouseColumns?: string[];
}

export class StockImportError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

const norm = (v: GridCell) => String(v ?? "").replace(/\s+/g, "").trim();
const normName = (s: string) => s.replace(/주식회사|\(주\)|㈜|\s+/g, "").toLowerCase();

/**
 * ECOUNT 창고 개편 과도기 별칭 매핑:
 * 파이온텍(3PL) · 세종 R&D센터 → 세종 창고(W-SJ), 뉴앤뉴 → W-NN, 다이아/다이아제약 → W-DIA
 */
function resolveWarehouseByAlias(
  rawHeader: string,
  warehouses: StockImportWarehouse[]
): string | null {
  const raw = rawHeader.trim();
  if (!raw) return null;
  const n = normName(raw);

  // 1. Direct match against configured manufacturers/warehouses
  const direct = warehouses.find(
    (x) =>
      normName(x.name) === n ||
      x.code.toLowerCase() === n ||
      x.ecountWarehouseCode.toLowerCase() === n
  );
  if (direct) return direct.ecountWarehouseCode;

  // 2. Transition aliases for Wettrust's 3 SCM warehouses (W-SJ / W-NN / W-DIA)
  const byCode = (code: string) =>
    warehouses.find((w) => w.code === code || w.ecountWarehouseCode === code)?.ecountWarehouseCode ?? null;

  if (/파이온텍|3pl|세종|sejong|w-?sj/i.test(n)) return byCode("SEJONG") ?? byCode("W-SJ");
  if (/뉴앤뉴|newnnew|w-?nn/i.test(n)) return byCode("NEWNNEW") ?? byCode("W-NN");
  if (/다이아|dia|w-?dia/i.test(n)) return byCode("DIA") ?? byCode("W-DIA");

  return null;
}

/** 숫자 셀 → 10진 문자열(부동소수 연산 없이 Decimal로 넘김). */
function toQtyString(v: GridCell): string | null {
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  const s = String(v ?? "").replace(/,/g, "").trim();
  return /^-?\d+(\.\d+)?$/.test(s) ? s : null;
}

const PIVOT_META_HEADERS = new Set([
  "품목코드",
  "품목명",
  "품명",
  "규격",
  "규격명",
  "단위",
  "재고PCS",
  "재고EA",
  "안전재고",
  "안전재고EA",
  "합계",
  "총계",
  "소계",
  "상태",
  "재고상태",
  "구분",
  "비고",
]);

/**
 * grid: 시트의 모든 행(0부터). 머리글은 '품목코드'가 있는 첫 행.
 * - 세로형: '재고수량'/'현재고'/'재고'/'수량' 열 존재
 * - 가로형(ECOUNT 창고별 재고현황): '합계' 뒤에 각 창고명이 열 헤더로 배치됨
 */
export function parseEcountStockGrid(
  grid: GridCell[][],
  opts: { warehouses: StockImportWarehouse[]; defaultWarehouseCode?: string | null }
): StockImportResult {
  const headerIdx = grid.findIndex((r) => r.some((c) => norm(c) === "품목코드"));
  if (headerIdx < 0) {
    throw new StockImportError("NO_HEADER", "'품목코드' 머리글을 찾을 수 없습니다. ECOUNT 재고현황(창고별) 엑셀을 올려 주세요.");
  }

  let detectedAsOfDate: string | undefined;
  for (let i = 0; i < headerIdx && !detectedAsOfDate; i++) {
    for (const cell of grid[i] ?? []) {
      const txt = String(cell ?? "");
      const m = txt.match(/(20\d{2})[-./년\s]+(1[0-2]|0?[1-9])[-./월\s]+(3[01]|[12]\d|0?[1-9])/);
      if (m) {
        const candidate = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
        const dt = new Date(`${candidate}T00:00:00Z`);
        if (!Number.isNaN(dt.getTime()) && dt.toISOString().startsWith(candidate)) {
          detectedAsOfDate = candidate;
          break;
        }
      }
    }
  }
  const rawHeader = grid[headerIdx].map((c) => String(c ?? "").trim());
  const header = grid[headerIdx].map(norm);
  const col = (names: string[]) => {
    for (const n of names) {
      const i = header.indexOf(n);
      if (i >= 0) return i;
    }
    return -1;
  };
  const codeCol = header.indexOf("품목코드");
  const qtyCol = col(["재고수량", "현재고", "현재고수량", "재고", "수량"]);
  const whCodeCol = col(["창고코드"]);
  const whNameCol = col(["창고명", "창고"]);
  const statusCol = col(["상태", "재고상태", "구분", "비고"]);

  // Detect horizontal pivot format (real ECOUNT 창고별 재고현황): no vertical qtyCol, has warehouse columns after 합계/규격
  if (qtyCol < 0 && whCodeCol < 0 && whNameCol < 0) {
    const mappedCols: { idx: number; header: string; warehouseCode: string }[] = [];
    const unmappedCols: string[] = [];

    for (let c = 0; c < rawHeader.length; c++) {
      const h = rawHeader[c];
      const hn = header[c];
      if (!h || PIVOT_META_HEADERS.has(hn)) continue;
      const whCode = resolveWarehouseByAlias(h, opts.warehouses);
      if (whCode) {
        mappedCols.push({ idx: c, header: h, warehouseCode: whCode });
      } else {
        unmappedCols.push(h);
      }
    }

    if (mappedCols.length > 0) {
      const sums = new Map<string, StockRow>();
      const skipped: StockImportResult["skipped"] = [];
      const omittedRows: { rowNumber: number; itemCode: string; reason: string }[] = [];
      const unmappedIdxList = unmappedCols.map((h) => ({
        header: h,
        idx: rawHeader.indexOf(h),
      }));

      for (let i = headerIdx + 1; i < grid.length; i++) {
        const r = grid[i];
        const code = String(r[codeCol] ?? "").trim();
        if (!code) continue;
        if (/합계|소계|총계|^\d{4}\/\d{2}\/\d{2}/.test(code)) continue;

        const statusText = statusCol >= 0 ? String(r[statusCol] ?? "").trim() : "";
        const isHoldOrOld = /구버전|보류|불량|폐기|단종|HOLD|OLD|OBSOLETE/i.test(statusText);

        let matchedAnyWh = false;
        for (const mc of mappedCols) {
          const rawVal = r[mc.idx];
          if (rawVal === null || rawVal === undefined || String(rawVal).trim() === "") continue;
          const qty = toQtyString(rawVal);
          if (qty === null) continue;
          matchedAnyWh = true;
          const k = `${mc.warehouseCode}\u0001${code}`;
          const cur = sums.get(k);
          const usable = cur ? cur.usable !== false && !isHoldOrOld : !isHoldOrOld;
          const holdReason = isHoldOrOld ? statusText : (cur?.holdReason ?? null);
          sums.set(k, {
            warehouseCode: mc.warehouseCode,
            itemCode: code,
            qty: (cur?.qty ?? dec(0)).plus(dec(qty)),
            usable,
            holdReason,
          });
        }

        if (!matchedAnyWh) {
          const otherWhNames = unmappedIdxList
            .filter((u) => {
              if (u.idx < 0) return false;
              const q = toQtyString(r[u.idx]);
              return q !== null && !dec(q).isZero();
            })
            .map((u) => u.header);
          omittedRows.push({
            rowNumber: i + 1,
            itemCode: code,
            reason:
              otherWhNames.length > 0
                ? `미매핑 창고(${otherWhNames.join(", ")})에만 재고 존재`
                : `매핑된 창고(${mappedCols.map((m) => m.warehouseCode).join("·")}) 수량 없음`,
          });
        }
      }

      if (sums.size === 0) {
        throw new StockImportError("EMPTY", "매핑된 창고 열에 반영할 재고 행이 없습니다.");
      }

      return {
        rows: [...sums.values()],
        skipped,
        omittedRows,
        headerRowNumber: headerIdx + 1,
        usedDefaultWarehouse: false,
        detectedAsOfDate,
        format: "PIVOT",
        mappedWarehouseColumns: mappedCols.map((m) => ({ header: m.header, warehouseCode: m.warehouseCode })),
        unmappedWarehouseColumns: unmappedCols,
      };
    }

    throw new StockImportError("NO_QTY_COLUMN", "재고수량 열(재고수량/현재고/재고/수량) 또는 매핑 가능한 창고 열을 찾을 수 없습니다.");
  }

  const defaultWh = (opts.defaultWarehouseCode || "").trim();
  const knownCodes = new Set(opts.warehouses.map((w) => w.ecountWarehouseCode));
  const resolveWarehouse = (r: GridCell[]): string | null => {
    if (whCodeCol >= 0) {
      const c = String(r[whCodeCol] ?? "").trim();
      if (c) return resolveWarehouseByAlias(c, opts.warehouses) ?? c;
    }
    if (whNameCol >= 0) {
      const raw = String(r[whNameCol] ?? "").trim();
      if (raw) {
        return resolveWarehouseByAlias(raw, opts.warehouses);
      }
    }
    return defaultWh || null;
  };

  if (whCodeCol < 0 && whNameCol < 0 && !defaultWh) {
    throw new StockImportError("NO_WAREHOUSE", "엑셀에 창고 열이 없습니다. 재고를 반영할 제조소(창고)를 선택해 주세요.");
  }
  if (defaultWh && !knownCodes.has(defaultWh)) {
    throw new StockImportError("UNKNOWN_WAREHOUSE", `등록되지 않은 창고 코드입니다: ${defaultWh}`);
  }

  const sums = new Map<string, StockRow>();
  const skipped: StockImportResult["skipped"] = [];
  for (let i = headerIdx + 1; i < grid.length; i++) {
    const r = grid[i];
    const rowNumber = i + 1;
    const code = String(r[codeCol] ?? "").trim();
    if (!code) continue;
    if (/합계|소계|총계/.test(code)) continue;
    const qty = toQtyString(r[qtyCol]);
    if (qty === null) {
      skipped.push({ rowNumber, reason: `${code}: 수량이 숫자가 아닙니다` });
      continue;
    }
    const wh = resolveWarehouse(r);
    if (!wh) {
      skipped.push({ rowNumber, reason: `${code}: 창고를 제조소와 연결할 수 없습니다` });
      continue;
    }
    const statusText = statusCol >= 0 ? String(r[statusCol] ?? "").trim() : "";
    const isHoldOrOld = /구버전|보류|불량|폐기|단종|HOLD|OLD|OBSOLETE/i.test(statusText);
    const k = `${wh}\u0001${code}`;
    const cur = sums.get(k);
    const usable = cur ? cur.usable !== false && !isHoldOrOld : !isHoldOrOld;
    const holdReason = isHoldOrOld ? statusText : (cur?.holdReason ?? null);
    sums.set(k, {
      warehouseCode: wh,
      itemCode: code,
      qty: (cur?.qty ?? dec(0)).plus(dec(qty)),
      usable,
      holdReason,
    });
  }

  if (sums.size === 0) {
    throw new StockImportError("EMPTY", "반영할 재고 행이 없습니다.");
  }

  return {
    rows: [...sums.values()],
    skipped,
    headerRowNumber: headerIdx + 1,
    usedDefaultWarehouse: whCodeCol < 0 && whNameCol < 0,
    detectedAsOfDate,
    format: "VERTICAL",
  };
}
