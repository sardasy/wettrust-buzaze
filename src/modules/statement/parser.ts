import ExcelJS from "exceljs";
import type { PaymentType, TaxType } from "@prisma/client";

export interface ParsedStatementRow {
  rowNumber: number;
  vendorNameRaw: string;
  businessRegNoRaw: string | null;
  category: string;
  rawItemName: string;
  spec: string;
  unit: string;
  billedQty: number;
  billedUnitPrice: number;
  billedSupplyAmount: bigint;
  billedVatAmount: bigint;
  billedTotalAmount: bigint;
  taxType: TaxType;
  paymentType: PaymentType;
  unitPriceBlank?: boolean;
  paymentTypeExplicit?: boolean;
  note: string | null;
}

function norm(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v).replace(/\r?\n/g, "").replace(/\s+/g, "").trim().toLowerCase();
}

function cellStr(cell: ExcelJS.Cell): string {
  const v = cell.value;
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    if ("result" in v && v.result !== undefined && v.result !== null) {
      return String(v.result).trim();
    }
    if ("richText" in v && Array.isArray(v.richText)) {
      return v.richText.map((t) => t.text).join("").trim();
    }
    if ("text" in v && typeof v.text === "string") {
      return v.text.trim();
    }
  }
  return String(v).trim();
}

function isBlankCell(cell: ExcelJS.Cell): boolean {
  const v = cell.value;
  if (v === null || v === undefined) return true;
  if (typeof v === "object" && "result" in v) {
    if (v.result === null || v.result === undefined) return true;
    const s = String(v.result).trim();
    return s === "" || s === "-";
  }
  const s = cellStr(cell).trim();
  return s === "" || s === "-";
}

function cellNum(cell: ExcelJS.Cell): number {
  const v = cell.value;
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v === "object" && "result" in v && typeof v.result === "number") {
    return Number.isFinite(v.result) ? v.result : 0;
  }
  const str = cellStr(cell).replace(/[₩,원\s]/g, "");
  if (!str || str === "-") return 0;
  const n = Number(str);
  return Number.isFinite(n) ? n : 0;
}

const HEADER_ALIASES = {
  vendor: ["업체명", "거래처명", "거래처", "공급처", "업체"],
  bizNo: ["사업자번호", "사업자등록번호"],
  category: ["구분", "분류"],
  itemName: ["품명", "품목명", "품목"],
  spec: ["규격", "단위"],
  quantity: ["수량", "청구수량", "납품수량"],
  unitPrice: ["단가", "단가(원)"],
  supplyAmount: ["공급가액", "공급가액(원)"],
  vatAmount: ["부가세", "부가세(원)", "세액"],
  totalAmount: ["금액", "금액(원)", "합계", "합계금액"],
  paymentType: ["유·무상", "유무상", "유무상구분"],
  note: ["비고", "메모"],
} as const;

type FieldKey = keyof typeof HEADER_ALIASES;

function inferStatementUnit(params: {
  vendorName: string;
  itemName: string;
  spec: string;
  note: string | null;
}): string {
  const combined = `${params.spec} ${params.note ?? ""} ${params.itemName}`.toLowerCase();
  if (/\bkg\b/.test(combined) || (params.vendorName.includes("메디트리") && combined.includes("54"))) {
    return "kg";
  }
  if (
    params.vendorName.includes("청주씨엠씨") ||
    /r\/l|롤|1500m/.test(combined)
  ) {
    return "R/L";
  }
  return params.spec && params.spec.length <= 6 ? params.spec : "ea";
}

export async function parseStatementExcel(params: {
  buffer: Buffer | Uint8Array;
  yearMonth?: string;
  sheetName?: string;
}): Promise<{ sheetName: string; rows: ParsedStatementRow[] }> {
  const wb = new ExcelJS.Workbook();
  const ab = params.buffer.buffer.slice(
    params.buffer.byteOffset,
    params.buffer.byteOffset + params.buffer.byteLength
  );
  await wb.xlsx.load(ab as ArrayBuffer);

  function detectHeader(ws: ExcelJS.Worksheet) {
    for (let r = 1; r <= Math.min(ws.rowCount, 20); r++) {
      const row = ws.getRow(r);
      const map = new Map<FieldKey, number>();
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const n = norm(cellStr(cell));
        if (!n) return;
        for (const key of Object.keys(HEADER_ALIASES) as FieldKey[]) {
          if (map.has(key)) continue;
          if (HEADER_ALIASES[key].some((a) => norm(a) === n)) {
            map.set(key, colNumber);
          }
        }
      });
      if (
        map.has("vendor") &&
        map.has("itemName") &&
        (map.has("supplyAmount") || map.has("quantity"))
      ) {
        return { headerRow: r, colMap: map };
      }
    }
    return null;
  }

  let sheet: ExcelJS.Worksheet | null = null;
  let headerRow = -1;
  let colMap = new Map<FieldKey, number>();

  if (params.sheetName) {
    const ws = wb.getWorksheet(params.sheetName);
    if (ws) {
      const found = detectHeader(ws);
      if (found) {
        sheet = ws;
        headerRow = found.headerRow;
        colMap = found.colMap;
      }
    }
  } else {
    const targetYear = params.yearMonth?.split("-")[0] ?? "";
    const targetMonthNum = params.yearMonth ? Number(params.yearMonth.split("-")[1] || 0) : 0;
    const monthTag = targetMonthNum > 0 ? `${targetMonthNum}월` : "";

    let bestScore = -1;
    for (const ws of wb.worksheets) {
      const found = detectHeader(ws);
      if (!found) continue;

      let score = 10;
      const wsName = ws.name.replace(/\s+/g, "");
      if (monthTag && wsName.includes(monthTag)) score += 40;
      if (wsName.includes("세부")) score += 20;
      if (found.colMap.has("quantity") && found.colMap.has("unitPrice")) score += 15;

      // Prefer sheet whose top title rows match target year (e.g. 2026 vs 2025)
      if (targetYear) {
        let titleText = "";
        for (let r = 1; r < found.headerRow; r++) {
          ws.getRow(r).eachCell({ includeEmpty: false }, (c) => {
            titleText += " " + cellStr(c);
          });
        }
        if (titleText.includes(targetYear)) score += 30;
      }
      score += Math.min(ws.rowCount, 100) / 10;

      if (score > bestScore) {
        bestScore = score;
        sheet = ws;
        headerRow = found.headerRow;
        colMap = found.colMap;
      }
    }
  }

  if (!sheet || headerRow === -1) {
    throw new Error("명세서 엑셀 헤더를 찾을 수 없습니다. (필수 열: 업체명, 품명, 수량/공급가액)");
  }

  const rows: ParsedStatementRow[] = [];
  let lastVendor = "";
  let lastCategory = "부자재";
  let lastBizNo: string | null = null;

  for (let r = headerRow + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const rawVendor = cellStr(row.getCell(colMap.get("vendor")!));
    const rawItemName = cellStr(row.getCell(colMap.get("itemName")!));

    if (/소계$|금액\s*합계|TOTAL\s*금액합계|^합계$/i.test(rawVendor)) {
      continue;
    }
    if (!rawVendor && !rawItemName) continue;
    if (!rawItemName) continue;

    const vendorName = (rawVendor || lastVendor).replace(/\r?\n/g, "").trim();
    if (rawVendor) lastVendor = rawVendor;

    const catCol = colMap.get("category");
    const rawCat = catCol ? cellStr(row.getCell(catCol)) : "";
    const category = rawCat || lastCategory;
    if (rawCat) lastCategory = rawCat;

    const bizCol = colMap.get("bizNo");
    const rawBiz = bizCol ? cellStr(row.getCell(bizCol)) || null : null;
    const bizNo = rawBiz ?? (rawVendor ? null : lastBizNo);
    if (rawVendor) lastBizNo = rawBiz;

    const specCol = colMap.get("spec");
    const qtyCol = colMap.get("quantity");
    const priceCol = colMap.get("unitPrice");
    const supplyCol = colMap.get("supplyAmount");
    const vatCol = colMap.get("vatAmount");
    const totalCol = colMap.get("totalAmount");
    const paymentCol = colMap.get("paymentType");
    const noteCol = colMap.get("note");

    const billedQty = qtyCol ? cellNum(row.getCell(qtyCol)) : 0;
    const rawPriceBlank = priceCol ? isBlankCell(row.getCell(priceCol)) : false;
    const billedUnitPrice = priceCol && !rawPriceBlank ? cellNum(row.getCell(priceCol)) : 0;
    const supplyNum = supplyCol ? cellNum(row.getCell(supplyCol)) : 0;
    const unitPriceBlank = rawPriceBlank && supplyNum === 0;
    const billedSupplyAmount = BigInt(
      Math.round(supplyNum || billedQty * billedUnitPrice)
    );
    const billedVatAmount = vatCol
      ? BigInt(Math.round(cellNum(row.getCell(vatCol))))
      : 0n;
    const rawTotal = totalCol
      ? BigInt(Math.round(cellNum(row.getCell(totalCol))))
      : billedSupplyAmount + billedVatAmount;
    const billedTotalAmount =
      rawTotal === 0n && billedSupplyAmount !== 0n
        ? billedSupplyAmount + billedVatAmount
        : rawTotal;

    const rawPayment = paymentCol ? cellStr(row.getCell(paymentCol)) : "";
    const isExplicitFree = /무상|free/i.test(rawPayment);
    const isExplicitPaid = /유상|paid/i.test(rawPayment);
    const paymentTypeExplicit = isExplicitFree || isExplicitPaid;
    // 조각 1 #6: 단가가 빈 줄은 0원이나 무상으로 자동 단정하지 않는다.
    const paymentType: PaymentType = isExplicitFree
      ? "FREE"
      : isExplicitPaid
        ? "PAID"
        : unitPriceBlank
          ? "PAID"
          : billedQty > 0 && billedUnitPrice === 0 && billedSupplyAmount === 0n
            ? "FREE"
            : "PAID";

    const taxType: TaxType =
      billedSupplyAmount > 0n && billedVatAmount === 0n ? "ZERO_RATED" : "TAXABLE";

    const spec = specCol ? cellStr(row.getCell(specCol)) || "ea" : "ea";
    const note = noteCol ? cellStr(row.getCell(noteCol)) || null : null;
    const unit = inferStatementUnit({
      vendorName,
      itemName: rawItemName,
      spec,
      note,
    });

    rows.push({
      rowNumber: r,
      vendorNameRaw: vendorName,
      businessRegNoRaw: bizNo,
      category,
      rawItemName: rawItemName.replace(/\r?\n/g, " ").trim(),
      spec,
      unit,
      billedQty,
      billedUnitPrice,
      billedSupplyAmount,
      billedVatAmount,
      billedTotalAmount,
      taxType,
      paymentType,
      unitPriceBlank,
      paymentTypeExplicit,
      note,
    });
  }

  return { sheetName: sheet.name, rows };
}
