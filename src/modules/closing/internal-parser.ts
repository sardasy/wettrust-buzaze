import ExcelJS from "exceljs";
import type { PaymentType, TaxType } from "@prisma/client";

export interface ParsedInternalLine {
  rowNumber: number;
  vendorNameRaw: string;
  businessRegNoRaw: string | null;
  category: string;
  itemName: string;
  spec: string;
  quantity: number;
  unitPrice: number;
  supplyAmount: bigint;
  vatAmount: bigint;
  totalAmount: bigint;
  taxType: TaxType;
  paymentType: PaymentType;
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
  vendor: ["업체명", "거래처명", "거래처", "공급처"],
  bizNo: ["사업자번호", "사업자등록번호"],
  category: ["구분", "분류"],
  itemName: ["품명", "품목명", "품목"],
  spec: ["규격", "단위"],
  quantity: ["수량"],
  unitPrice: ["단가", "단가(원)"],
  supplyAmount: ["공급가액", "공급가액(원)"],
  vatAmount: ["부가세", "부가세(원)", "세액"],
  totalAmount: ["금액", "금액(원)", "합계", "합계금액"],
  paymentType: ["유·무상", "유무상", "유무상구분"],
  note: ["비고", "메모"],
} as const;

type FieldKey = keyof typeof HEADER_ALIASES;

export async function parseInternalPurchaseExcel(params: {
  buffer: Buffer | Uint8Array;
  yearMonth?: string;
  sheetName?: string;
}): Promise<{ sheetName: string; rows: ParsedInternalLine[] }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(params.buffer) as unknown as ExcelJS.Buffer);

  function detectHeader(ws: ExcelJS.Worksheet) {
    for (let r = 1; r <= Math.min(ws.rowCount, 25); r++) {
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
      if (map.has("vendor") && map.has("itemName") && map.has("supplyAmount")) {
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
    const names = wb.worksheets.map((w) => w.name).slice(0, 6).join(", ");
    throw new Error(
      `내부 매입 리스트 엑셀 헤더를 찾을 수 없습니다. (필수 열: 업체명, 품명, 공급가액 / 확인된 시트: ${names || "없음"})`
    );
  }

  const rows: ParsedInternalLine[] = [];
  let lastVendor = "";
  let lastCategory = "부자재";
  let lastBizNo: string | null = null;

  for (let r = headerRow + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const rawVendor = cellStr(row.getCell(colMap.get("vendor")!));
    const itemName = cellStr(row.getCell(colMap.get("itemName")!));

    if (/소계$|금액\s*합계|TOTAL\s*금액합계|^합계$/i.test(rawVendor)) {
      continue;
    }
    if (!rawVendor && !itemName) continue;
    if (!itemName) continue;

    const vendorName = rawVendor || lastVendor;
    if (rawVendor) {
      lastVendor = rawVendor;
    }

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
    const supplyCol = colMap.get("supplyAmount")!;
    const vatCol = colMap.get("vatAmount");
    const totalCol = colMap.get("totalAmount");
    const paymentCol = colMap.get("paymentType");
    const noteCol = colMap.get("note");

    const quantity = qtyCol ? cellNum(row.getCell(qtyCol)) : 0;
    const unitPrice = priceCol ? cellNum(row.getCell(priceCol)) : 0;
    const supplyNum = cellNum(row.getCell(supplyCol));
    const supplyAmount = BigInt(
      Math.round(supplyNum || quantity * unitPrice)
    );
    const vatAmount = vatCol
      ? BigInt(Math.round(cellNum(row.getCell(vatCol))))
      : 0n;
    const totalAmount = totalCol
      ? BigInt(Math.round(cellNum(row.getCell(totalCol))))
      : supplyAmount + vatAmount;

    const rawPayment = paymentCol ? cellStr(row.getCell(paymentCol)) : "";
    const paymentType: PaymentType =
      /무상|free/i.test(rawPayment) ||
      (quantity > 0 && unitPrice === 0 && supplyAmount === 0n)
        ? "FREE"
        : "PAID";

    const taxType: TaxType =
      supplyAmount > 0n && vatAmount === 0n ? "ZERO_RATED" : "TAXABLE";

    rows.push({
      rowNumber: r,
      vendorNameRaw: vendorName.replace(/\r?\n/g, ""),
      businessRegNoRaw: bizNo,
      category,
      itemName,
      spec: specCol ? cellStr(row.getCell(specCol)) || "ea" : "ea",
      quantity,
      unitPrice,
      supplyAmount,
      vatAmount,
      totalAmount:
        totalAmount === 0n && supplyAmount !== 0n
          ? supplyAmount + vatAmount
          : totalAmount,
      taxType,
      paymentType,
      note: noteCol ? cellStr(row.getCell(noteCol)) || null : null,
    });
  }

  return { sheetName: sheet.name, rows };
}
