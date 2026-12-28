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
  /** 유·무상 열에 명시적으로 무상(FREE)이 기재된 경우에만 true (단가 0원 자동 추론은 false) */
  paymentTypeExplicit: boolean;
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

const OWN_COMPANY_RE = /웨트러스트|wettrust/i;
const SUMMARY_ROW_RE =
  /소계$|금액\s*합계|TOTAL\s*금액합계|^합계$|^총합계$|^총계$|총\s*수량\s*:|공급가액\s*:.*합계\s*:/i;

function detectSupplierFromHeaderOrMeta(
  ws: ExcelJS.Worksheet,
  headerRow: number,
  fileName?: string
): string | null {
  // 1) Header rows above table: explicit 공급자/발행처/상호 label (excluding own company)
  for (let r = 1; r < headerRow; r++) {
    const row = ws.getRow(r);
    const cells: string[] = [];
    row.eachCell({ includeEmpty: false }, (c) => {
      const s = cellStr(c);
      if (s) cells.push(s);
    });
    for (let i = 0; i < cells.length; i++) {
      const cur = cells[i];
      const inline = cur.match(/^(?:공급자|공급처|발행처|업체명|상\s*호)\s*[:：]\s*(.+)$/);
      if (inline && inline[1] && !OWN_COMPANY_RE.test(inline[1])) {
        return inline[1].trim();
      }
      if (/^(?:공급자|공급처|발행처|업체명|상\s*호)$/.test(cur) && cells[i + 1] && !OWN_COMPANY_RE.test(cells[i + 1])) {
        return cells[i + 1].trim();
      }
    }
    const line = cells.join(" ");
    const titleMatch = line.match(/^([가-힣A-Za-z0-9()㈜.\s]{2,25}?)\s*(?:거래명세서|매입명세|매출명세|거래내역)/);
    if (titleMatch && titleMatch[1] && !OWN_COMPANY_RE.test(titleMatch[1])) {
      return titleMatch[1].trim();
    }
  }

  // 2) Sheet name if not generic
  const sn = ws.name.trim();
  if (
    sn &&
    !/^(?:sheet\d*|거래내역|거래명세|매입|매출|세부|내역|\d+월)$/i.test(sn) &&
    !OWN_COMPANY_RE.test(sn)
  ) {
    return sn;
  }

  // 3) File name prefix (e.g. "유림산업_2026-11_거래명세서.xlsx" -> "유림산업")
  if (fileName) {
    const base = fileName.replace(/\.[^.]+$/, "").trim();
    const cleaned = base
      .replace(/^\d{4}[-_.]?\d{0,2}[-_.]?\d{0,2}\s*[-_]?\s*/, "")
      .replace(/\s*[-_]\s*(?:\d{4}|\d{1,2}월|거래명세서|매입|매출|내역|명세서|확정).*$/i, "")
      .replace(/\s*(?:거래명세서|매입명세서|매출명세서|거래내역).*$/i, "")
      .trim();
    if (cleaned && cleaned.length >= 2 && !OWN_COMPANY_RE.test(cleaned)) {
      return cleaned;
    }
  }

  return null;
}

export async function parseInternalPurchaseExcel(params: {
  buffer: Buffer | Uint8Array;
  yearMonth?: string;
  sheetName?: string;
  fileName?: string;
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

  const fallbackSupplier = detectSupplierFromHeaderOrMeta(sheet, headerRow, params.fileName);

  const rows: ParsedInternalLine[] = [];
  let lastVendor = "";
  let lastCategory = "부자재";
  let lastBizNo: string | null = null;

  for (let r = headerRow + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const rawVendor = cellStr(row.getCell(colMap.get("vendor")!));
    const itemName = cellStr(row.getCell(colMap.get("itemName")!));

    if (SUMMARY_ROW_RE.test(rawVendor) || SUMMARY_ROW_RE.test(itemName)) {
      continue;
    }
    if (!rawVendor && !itemName) continue;
    if (!itemName) continue;

    // 공급받는 자(당사: 웨트러스트)가 거래처 열에 들어 있는 업체 발행 명세서인 경우 실제 공급자로 치환
    const resolvedRawVendor =
      rawVendor && OWN_COMPANY_RE.test(rawVendor) && fallbackSupplier
        ? fallbackSupplier
        : rawVendor;
    const vendorName = resolvedRawVendor || lastVendor;
    if (resolvedRawVendor) {
      lastVendor = resolvedRawVendor;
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
    const paymentTypeExplicit = /무상|free/i.test(rawPayment);
    const paymentType: PaymentType =
      paymentTypeExplicit ||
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
      paymentTypeExplicit,
      note: noteCol ? cellStr(row.getCell(noteCol)) || null : null,
    });
  }

  return { sheetName: sheet.name, rows };
}
