import ExcelJS from "exceljs";
import { createItemMatcher, normalizeVendorName } from "@/modules/master";
import type { PaymentType, TaxType } from "@prisma/client";

export interface ImportVendorCandidate {
  id: string;
  code: string | null;
  name: string;
  legalName: string | null;
  aliases: string[];
  taxType: TaxType;
}

export interface ImportItemCandidate {
  id: string;
  name: string;
  vendorId: string | null;
  vendorName?: string | null;
  vendorItemCode: string | null;
  ecountItemCode: string | null;
  rawNameAliases: string[];
  unit: string;
  spec: string | null;
  defaultUnitPrice: unknown;
  paymentType: PaymentType;
}

export interface ParsedPurchaseOrderExcelRow {
  sheetName: string;
  rowNumber: number;
  closingTag: string | null;
  orderDate: string;
  orderYearMonth: string;
  requestedDeliveryDate: string | null;
  requestedDeliveryRaw: string | null;
  vendorNameRaw: string;
  vendorId: string | null;
  matchedVendorName: string | null;
  itemNameRaw: string;
  itemCodeRaw: string | null;
  itemId: string | null;
  standardItemName: string | null;
  spec: string | null;
  unit: string;
  orderQty: number;
  unitPrice: number;
  taxType: TaxType;
  paymentType: PaymentType;
  deliveryLocation: string;
  deliveryLocationInferred: boolean;
  isConsigned: boolean;
  note: string | null;
  warnings: string[];
}

export interface SkippedExcelRow {
  rowNumber: number;
  reason: string;
  rawSummary: string;
}

export interface ParsedPurchaseOrderExcelResult {
  sheetName: string;
  headerRowNumber: number;
  rows: ParsedPurchaseOrderExcelRow[];
  skipped: SkippedExcelRow[];
  availableMonths: string[];
  unmatchedVendors: string[];
  summary: {
    totalRows: number;
    matchedVendorRows: number;
    matchedItemRows: number;
    warningRows: number;
    skippedRows: number;
  };
}

function cellToString(value: ExcelJS.CellValue): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("result" in value && value.result != null) {
      return cellToString(value.result as ExcelJS.CellValue);
    }
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((t) => t.text).join("");
    }
    if ("text" in value && typeof value.text === "string") {
      return value.text;
    }
  }
  return String(value);
}

function cleanText(raw: string): string {
  return raw.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
}

function parseExcelDateToYmd(value: ExcelJS.CellValue): string | null {
  if (value == null) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    // Use UTC date components to avoid local timezone drift on Excel dates
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, "0");
    const d = String(value.getUTCDate()).padStart(2, "0");
    if (y >= 2000 && y <= 2100) return `${y}-${m}-${d}`;
  }
  if (typeof value === "object" && "result" in value && value.result != null) {
    return parseExcelDateToYmd(value.result as ExcelJS.CellValue);
  }
  const s = cleanText(cellToString(value));
  if (!s) return null;

  // YYYY-MM-DD or YYYY.MM.DD or YYYY/MM/DD
  let m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
  if (m) {
    return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  }
  // M/D/YYYY (common in Excel text/formatted dates)
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) {
    return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  }
  // Excel serial number
  if (typeof value === "number" && value > 30000 && value < 70000) {
    const epoch = Date.UTC(1899, 11, 30);
    const d = new Date(epoch + Math.round(value) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  return null;
}

function parseNumeric(value: ExcelJS.CellValue): number | null {
  if (value == null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "object" && "result" in value && value.result != null) {
    return parseNumeric(value.result as ExcelJS.CellValue);
  }
  const s = cleanText(cellToString(value)).replace(/,/g, "");
  if (!s || s === "-" || s === "?" || s.startsWith("#")) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

interface ColumnMap {
  closingTagCol?: number;
  orderDateCol: number;
  requestedDateCol?: number;
  vendorCol: number;
  itemNameCol: number;
  itemCodeCol?: number;
  specCol?: number;
  noteCol?: number;
  qtyCol: number;
  unitPriceCol?: number;
  deliveryLocationCol?: number;
  isConsignedCol?: number;
  extraNoteCol?: number;
}

function normalizeHeaderKey(raw: string): string {
  return raw
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+/g, "")
    .trim()
    .toLowerCase();
}

function pickHeaderCol(
  headers: Map<string, number>,
  aliases: readonly string[]
): number | undefined {
  for (const a of aliases) {
    const key = normalizeHeaderKey(a);
    const col = headers.get(key);
    if (col !== undefined) return col;
  }
  return undefined;
}

const DATE_ALIASES = ["일자", "발주일", "발주일자", "발주날짜", "주문일", "주문일자", "작성일", "작성일자", "날짜"];
const VENDOR_ALIASES = ["업체", "업체명", "거래처", "거래처명", "공급처", "공급처명", "공급업체", "매입처", "협력사"];
const ITEM_ALIASES = ["품목", "품목명", "품명", "제품명", "자재명", "부자재명", "상품명"];
const QTY_ALIASES = ["수량", "발주수량", "주문수량", "발주량", "pack"];
const REQ_DATE_ALIASES = ["요청일", "납기요청일", "납기일", "납기일자", "입고요청일", "납품요청일"];
const CODE_ALIASES = ["품목코드", "자재코드", "상품코드", "코드"];
const SPEC_ALIASES = ["규격", "사이즈", "스펙"];
const NOTE_ALIASES = ["내용", "비고", "적요", "메모", "특이사항"];
const PRICE_ALIASES = ["단가", "매입단가", "발주단가"];
const DELIVERY_ALIASES = ["납품처", "배송지", "입고처", "제조소", "창고"];
const CONSIGNED_ALIASES = ["사급", "사급여부", "조달유형"];
const TOTAL_ALIASES = ["합계", "합계금액", "총액", "금액"];

function findHeaderInSheet(ws: ExcelJS.Worksheet): {
  headerRowNumber: number;
  cols: ColumnMap;
} | null {
  const maxScan = Math.min(ws.rowCount, 40);
  for (let r = 1; r <= maxScan; r++) {
    const row = ws.getRow(r);
    const headers = new Map<string, number>();
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const text = normalizeHeaderKey(cleanText(cellToString(cell.value)));
      if (text && !headers.has(text)) {
        headers.set(text, colNumber);
      }
    });

    const orderDateCol = pickHeaderCol(headers, DATE_ALIASES);
    const vendorCol = pickHeaderCol(headers, VENDOR_ALIASES);
    const itemNameCol = pickHeaderCol(headers, ITEM_ALIASES);
    const qtyCol = pickHeaderCol(headers, QTY_ALIASES);

    if (orderDateCol && vendorCol && itemNameCol && qtyCol) {
      const requestedDateCol = pickHeaderCol(headers, REQ_DATE_ALIASES);
      const itemCodeCol = pickHeaderCol(headers, CODE_ALIASES);
      const specCol = pickHeaderCol(headers, SPEC_ALIASES);
      const noteCol = pickHeaderCol(headers, NOTE_ALIASES);
      const unitPriceCol = pickHeaderCol(headers, PRICE_ALIASES);
      const deliveryLocationCol = pickHeaderCol(headers, DELIVERY_ALIASES);
      const isConsignedCol = pickHeaderCol(headers, CONSIGNED_ALIASES);
      const closingTagCol = orderDateCol > 1 ? orderDateCol - 1 : undefined;
      const totalCol = pickHeaderCol(headers, TOTAL_ALIASES);
      const extraNoteCol = totalCol ? totalCol + 1 : undefined;

      return {
        headerRowNumber: r,
        cols: {
          closingTagCol,
          orderDateCol,
          requestedDateCol,
          vendorCol,
          itemNameCol,
          itemCodeCol,
          specCol,
          noteCol,
          qtyCol,
          unitPriceCol,
          deliveryLocationCol,
          isConsignedCol,
          extraNoteCol,
        },
      };
    }
  }
  return null;
}

function diagnoseMissingPoHeader(wb: ExcelJS.Workbook): string {
  const sheetNames = wb.worksheets.map((w) => w.name);
  let looksLikeStatement = false;

  for (const ws of wb.worksheets) {
    const maxScan = Math.min(ws.rowCount, 30);
    for (let r = 1; r <= maxScan; r++) {
      const headers = new Map<string, number>();
      ws.getRow(r).eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const k = normalizeHeaderKey(cleanText(cellToString(cell.value)));
        if (k && !headers.has(k)) headers.set(k, colNumber);
      });
      const hasVendor = pickHeaderCol(headers, VENDOR_ALIASES) !== undefined;
      const hasItem = pickHeaderCol(headers, ITEM_ALIASES) !== undefined;
      const hasQty = pickHeaderCol(headers, QTY_ALIASES) !== undefined;
      const hasDate = pickHeaderCol(headers, DATE_ALIASES) !== undefined;
      if (hasVendor && hasItem && hasQty && !hasDate) {
        looksLikeStatement = true;
        break;
      }
    }
    if (looksLikeStatement) break;
  }

  if (looksLikeStatement) {
    return `부자재 발주 엑셀 헤더(일자, 업체, 품목, 수량)를 찾을 수 없습니다. 이 파일(시트: ${sheetNames.slice(0, 4).join(", ")})은 '일자(발주일)' 열이 없는 월별 명세서/마감 리스트로 보입니다. [2. 배분 원장·역기입] 탭의 '명세서 엑셀 업로드'를 이용해 주세요.`;
  }

  return `부자재 발주 엑셀 헤더(일자, 업체, 품목, 수량)를 찾을 수 없습니다. (확인된 시트: ${sheetNames.slice(0, 5).join(", ") || "없음"} — 필수 열: 일자/발주일, 업체/거래처명, 품목/품명, 수량/PACK)`;
}

function inferDeliveryLocation(texts: string[], defaultLocation: string): {
  location: string;
  inferred: boolean;
} {
  const joined = texts.join(" ");
  if (joined.includes("동구밭")) return { location: "동구밭", inferred: true };
  if (joined.includes("두원")) return { location: "두원", inferred: true };
  if (joined.includes("다이야")) return { location: "다이야(수출용)", inferred: true };
  if (joined.includes("사내포장")) return { location: "사내포장(웨트러스트)", inferred: true };
  if (joined.includes("노블스")) return { location: "노블스", inferred: true };
  if (joined.includes("코스메카")) return { location: "코스메카코리아(주)", inferred: true };
  if (joined.includes("콜마")) return { location: "한국콜마(주)", inferred: true };
  if (joined.includes("오송")) return { location: "오송 물류창고", inferred: true };
  return { location: defaultLocation, inferred: false };
}

function inferUnit(vendorName: string, itemName: string, matchedUnit?: string): string {
  if (vendorName.includes("메디트리") || itemName.includes("실리콘오일")) return "통";
  if (matchedUnit) return matchedUnit;
  if (vendorName.includes("청주씨엠씨") || itemName.includes("필름")) return "R/L";
  return "ea";
}

export async function parsePurchaseOrderExcel(params: {
  buffer: Buffer | Uint8Array;
  vendors: ImportVendorCandidate[];
  items: ImportItemCandidate[];
  defaultDeliveryLocation?: string;
  sheetName?: string;
}): Promise<ParsedPurchaseOrderExcelResult> {
  const wb = new ExcelJS.Workbook();
  const ab =
    params.buffer instanceof Buffer
      ? params.buffer.buffer.slice(
          params.buffer.byteOffset,
          params.buffer.byteOffset + params.buffer.byteLength
        )
      : params.buffer.buffer.slice(
          params.buffer.byteOffset,
          params.buffer.byteOffset + params.buffer.byteLength
        );
  await wb.xlsx.load(ab as ArrayBuffer);

  // Pick target sheet: explicit sheetName, or first sheet with valid PO header (preferring highest rowCount)
  let targetSheet: ExcelJS.Worksheet | null = null;
  let headerInfo: { headerRowNumber: number; cols: ColumnMap } | null = null;

  if (params.sheetName) {
    const ws = wb.getWorksheet(params.sheetName);
    if (ws) {
      headerInfo = findHeaderInSheet(ws);
      if (headerInfo) targetSheet = ws;
    }
  } else {
    let bestRowCount = -1;
    for (const ws of wb.worksheets) {
      const found = findHeaderInSheet(ws);
      if (found && ws.rowCount > bestRowCount) {
        bestRowCount = ws.rowCount;
        targetSheet = ws;
        headerInfo = found;
      }
    }
  }

  if (!targetSheet || !headerInfo) {
    throw new Error(diagnoseMissingPoHeader(wb));
  }

  const defaultLoc = (params.defaultDeliveryLocation ?? "코스메카코리아(주)").trim() || "코스메카코리아(주)";

  // Build normalized vendor lookup
  const vendorByNorm = new Map<string, ImportVendorCandidate>();
  for (const v of params.vendors) {
    vendorByNorm.set(normalizeVendorName(v.name), v);
    if (v.legalName) vendorByNorm.set(normalizeVendorName(v.legalName), v);
    for (const alias of v.aliases) {
      vendorByNorm.set(normalizeVendorName(alias), v);
    }
  }

  const itemMatcher = createItemMatcher(
    params.items.map((i) => ({
      id: i.id,
      ecountCode: i.ecountItemCode,
      ecountItemCode: i.ecountItemCode,
      vendorItemCode: i.vendorItemCode,
      kind: "MATERIAL" as const,
      name: i.name,
      rawNameAliases: i.rawNameAliases,
      category: "부자재",
      spec: i.spec,
      size: null,
      unit: i.unit,
      stockUnit: null,
      defaultUnitPrice: null,
      paymentType: i.paymentType,
      inventoryTracked: true,
      note: null,
      vendorId: i.vendorId,
      importId: null,
      vendorName: i.vendorName ?? null,
      isActive: true,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    }))
  );
  const itemByCode = new Map<string, ImportItemCandidate>();
  for (const it of params.items) {
    if (it.vendorItemCode) {
      itemByCode.set(it.vendorItemCode.replace(/\s+/g, "").toUpperCase(), it);
    }
    if (it.ecountItemCode) {
      itemByCode.set(it.ecountItemCode.replace(/\s+/g, "").toUpperCase(), it);
    }
  }

  const { headerRowNumber, cols } = headerInfo;
  const rows: ParsedPurchaseOrderExcelRow[] = [];
  const skipped: SkippedExcelRow[] = [];
  const monthSet = new Set<string>();
  const unmatchedVendorSet = new Set<string>();

  for (let r = headerRowNumber + 1; r <= targetSheet.rowCount; r++) {
    const row = targetSheet.getRow(r);
    const vendorRaw = cleanText(cellToString(row.getCell(cols.vendorCol).value));
    const itemNameRaw = cleanText(cellToString(row.getCell(cols.itemNameCol).value));
    const orderDate = parseExcelDateToYmd(row.getCell(cols.orderDateCol).value);
    const qty = parseNumeric(row.getCell(cols.qtyCol).value);

    // Completely blank row
    if (!vendorRaw && !itemNameRaw && !orderDate && qty == null) {
      continue;
    }

    const closingTag = cols.closingTagCol
      ? cleanText(cellToString(row.getCell(cols.closingTagCol).value)) || null
      : null;
    const specRaw = cols.specCol
      ? cleanText(cellToString(row.getCell(cols.specCol).value)) || null
      : null;
    const noteRaw = cols.noteCol
      ? cleanText(cellToString(row.getCell(cols.noteCol).value)) || null
      : null;
    const extraNote = cols.extraNoteCol
      ? cleanText(cellToString(row.getCell(cols.extraNoteCol).value)) || null
      : null;
    const itemCodeRaw = cols.itemCodeCol
      ? cleanText(cellToString(row.getCell(cols.itemCodeCol).value)) || null
      : null;

    // Skip cancelled orders
    if (
      (closingTag && closingTag.includes("발주취소")) ||
      (specRaw && specRaw.includes("발주취소"))
    ) {
      skipped.push({
        rowNumber: r,
        reason: "발주취소 행 제외",
        rawSummary: `${vendorRaw} / ${itemNameRaw}`,
      });
      continue;
    }

    // Skip non-order stock check rows (missing date or qty <= 0)
    if (!orderDate || qty == null || qty <= 0) {
      skipped.push({
        rowNumber: r,
        reason: !orderDate ? "발주일자 없음(재고확인/메모 행)" : "발주수량 없음",
        rawSummary: `${vendorRaw} / ${itemNameRaw}`,
      });
      continue;
    }

    if (!vendorRaw || !itemNameRaw) {
      skipped.push({
        rowNumber: r,
        reason: "업체명 또는 품목명 누락",
        rawSummary: `${vendorRaw || "(업체없음)"} / ${itemNameRaw || "(품목없음)"}`,
      });
      continue;
    }

    const warnings: string[] = [];

    // 1. Vendor auto-matching
    const matchedVendor = vendorByNorm.get(normalizeVendorName(vendorRaw)) ?? null;
    if (!matchedVendor) {
      unmatchedVendorSet.add(vendorRaw);
      warnings.push(`미등록 업체(${vendorRaw})`);
    }

    // 2. Requested delivery date auto-substitution
    const reqRawCell = cols.requestedDateCol ? row.getCell(cols.requestedDateCol).value : null;
    const requestedDeliveryRaw = reqRawCell != null ? cleanText(cellToString(reqRawCell)) || null : null;
    let requestedDeliveryDate = parseExcelDateToYmd(reqRawCell);
    if (!requestedDeliveryDate && requestedDeliveryRaw) {
      requestedDeliveryDate = orderDate;
      warnings.push(`요청일(${requestedDeliveryRaw}) → 발주일 치환`);
    }

    // 3. Item auto-matching (by code first, then itemMatcher aliases)
    const normalizedCode = itemCodeRaw?.replace(/\s+/g, "").toUpperCase();
    let matchedItem: ImportItemCandidate | null =
      (normalizedCode ? itemByCode.get(normalizedCode) : null) ?? null;
    if (!matchedItem) {
      const m = itemMatcher.match({
        vendorId: matchedVendor?.id ?? null,
        vendorName: matchedVendor?.name ?? vendorRaw,
        rawItemName: itemNameRaw,
      });
      if (m) {
        matchedItem = params.items.find((i) => i.id === m.id) ?? null;
      }
    }

    // 4. Unit price parsing
    const unitPriceRaw = cols.unitPriceCol ? row.getCell(cols.unitPriceCol).value : null;
    let unitPrice = parseNumeric(unitPriceRaw);
    if (unitPrice == null) {
      const fallback = matchedItem?.defaultUnitPrice != null ? Number(matchedItem.defaultUnitPrice) : 0;
      unitPrice = Number.isFinite(fallback) ? fallback : 0;
      warnings.push(
        fallback > 0
          ? `단가 미기재 → 마스터 단가(${fallback.toLocaleString()}원) 치환`
          : "단가 미정(0원) 확인 필요"
      );
    }

    // 5. Delivery location & Consigned (사급) — explicit file column takes priority over default/inference
    const explicitDelivery = cols.deliveryLocationCol
      ? cleanText(cellToString(row.getCell(cols.deliveryLocationCol).value)) || null
      : null;
    const explicitConsignedRaw = cols.isConsignedCol
      ? cleanText(cellToString(row.getCell(cols.isConsignedCol).value)).toUpperCase()
      : "";
    const combinedText = [itemNameRaw, specRaw ?? "", noteRaw ?? "", extraNote ?? "", itemCodeRaw ?? ""];
    const inferredLoc = inferDeliveryLocation(combinedText, defaultLoc);
    const deliveryLocation = explicitDelivery || inferredLoc.location;
    const deliveryLocationInferred = explicitDelivery ? false : inferredLoc.inferred;
    const isConsigned =
      explicitConsignedRaw === "Y" || explicitConsignedRaw === "YES" || explicitConsignedRaw === "TRUE" || explicitConsignedRaw.includes("사급")
        ? true
        : explicitConsignedRaw === "N" || explicitConsignedRaw === "NO" || explicitConsignedRaw === "FALSE" || explicitConsignedRaw.includes("자급")
          ? false
          : combinedText.some((t) => t.includes("사급")) ||
            deliveryLocation.includes("다이아") ||
            deliveryLocation.includes("뉴앤뉴") ||
            deliveryLocation === "코스메카코리아(주)" ||
            deliveryLocation === "한국콜마(주)" ||
            deliveryLocation === "동구밭";

    // 6. Compose note
    const noteParts: string[] = [];
    if (closingTag) noteParts.push(`[${closingTag}]`);
    if (requestedDeliveryRaw && !parseExcelDateToYmd(reqRawCell)) {
      noteParts.push(`요청일:${requestedDeliveryRaw}`);
    }
    if (noteRaw) noteParts.push(noteRaw);
    if (extraNote) noteParts.push(extraNote);

    const orderYearMonth = orderDate.slice(0, 7);
    monthSet.add(orderYearMonth);

    rows.push({
      sheetName: targetSheet.name,
      rowNumber: r,
      closingTag,
      orderDate,
      orderYearMonth,
      requestedDeliveryDate,
      requestedDeliveryRaw,
      vendorNameRaw: vendorRaw,
      vendorId: matchedVendor?.id ?? null,
      matchedVendorName: matchedVendor?.name ?? null,
      itemNameRaw,
      itemCodeRaw,
      itemId: matchedItem?.id ?? null,
      standardItemName: matchedItem?.name ?? null,
      spec: specRaw ?? matchedItem?.spec ?? null,
      unit: inferUnit(matchedVendor?.name ?? vendorRaw, itemNameRaw, matchedItem?.unit),
      orderQty: qty,
      unitPrice,
      taxType: matchedVendor?.taxType ?? "TAXABLE",
      paymentType: unitPrice === 0 ? "FREE" : matchedItem?.paymentType ?? "PAID",
      deliveryLocation,
      deliveryLocationInferred,
      isConsigned,
      note: noteParts.length > 0 ? noteParts.join(" / ") : null,
      warnings,
    });
  }

  return {
    sheetName: targetSheet.name,
    headerRowNumber,
    rows,
    skipped,
    availableMonths: Array.from(monthSet).sort().reverse(),
    unmatchedVendors: Array.from(unmatchedVendorSet).sort((a, b) => a.localeCompare(b, "ko-KR")),
    summary: {
      totalRows: rows.length,
      matchedVendorRows: rows.filter((r) => r.vendorId !== null).length,
      matchedItemRows: rows.filter((r) => r.itemId !== null).length,
      warningRows: rows.filter((r) => r.warnings.length > 0).length,
      skippedRows: skipped.length,
    },
  };
}
