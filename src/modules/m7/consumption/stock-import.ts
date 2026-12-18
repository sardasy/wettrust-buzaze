// ECOUNT 재고현황(창고별) 엑셀 → StockRow[]. 순수 함수: 머리글 위치·열 이름이 조금씩 달라도 읽습니다.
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
  headerRowNumber: number;
  usedDefaultWarehouse: boolean;
}

export class StockImportError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

const norm = (v: GridCell) => String(v ?? "").replace(/\s+/g, "").trim();
const normName = (s: string) => s.replace(/주식회사|\(주\)|㈜|\s+/g, "").toLowerCase();

/** 숫자 셀 → 10진 문자열(부동소수 연산 없이 Decimal로 넘김). */
function toQtyString(v: GridCell): string | null {
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  const s = String(v ?? "").replace(/,/g, "").trim();
  return /^-?\d+(\.\d+)?$/.test(s) ? s : null;
}

/**
 * grid: 시트의 모든 행(0부터). 머리글은 '품목코드'가 있는 첫 행.
 * 수량 열: 재고수량 > 현재고 > 재고 > 수량 순. 창고 열이 없으면 defaultWarehouseCode가 필요합니다.
 */
export function parseEcountStockGrid(
  grid: GridCell[][],
  opts: { warehouses: StockImportWarehouse[]; defaultWarehouseCode?: string | null }
): StockImportResult {
  const headerIdx = grid.findIndex((r) => r.some((c) => norm(c) === "품목코드"));
  if (headerIdx < 0) {
    throw new StockImportError("NO_HEADER", "'품목코드' 머리글을 찾을 수 없습니다. ECOUNT 재고현황(창고별) 엑셀을 올려 주세요.");
  }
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
  if (qtyCol < 0) {
    throw new StockImportError("NO_QTY_COLUMN", "재고수량 열(재고수량/현재고/재고/수량)을 찾을 수 없습니다.");
  }
  const whCodeCol = col(["창고코드"]);
  const whNameCol = col(["창고명", "창고"]);
  const statusCol = col(["상태", "재고상태", "구분", "비고"]);

  const defaultWh = (opts.defaultWarehouseCode || "").trim();
  const knownCodes = new Set(opts.warehouses.map((w) => w.ecountWarehouseCode));
  const resolveWarehouse = (r: GridCell[]): string | null => {
    if (whCodeCol >= 0) {
      const c = String(r[whCodeCol] ?? "").trim();
      if (c) return c;
    }
    if (whNameCol >= 0) {
      const n = normName(String(r[whNameCol] ?? ""));
      if (n) {
        const w = opts.warehouses.find(
          (x) => normName(x.name) === n || x.code.toLowerCase() === n || x.ecountWarehouseCode.toLowerCase() === n
        );
        if (w) return w.ecountWarehouseCode;
        return null;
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
    // Keep usable=false if any non-usable flag is present on that item/warehouse row
    const usable = cur ? (cur.usable !== false && !isHoldOrOld) : !isHoldOrOld;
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
  };
}
