import ExcelJS from "exceljs";
import {
  HometaxValidationError,
  type HometaxInvoiceRow,
  type HometaxParseResult,
  type HometaxTaxType,
} from "./types";

interface ColumnSpec {
  field:
    | "issueDate"
    | "approvalNo"
    | "supplierBizNo"
    | "supplierName"
    | "buyerBizNo"
    | "buyerAddress"
    | "itemName"
    | "supplyAmount"
    | "vatAmount"
    | "totalAmount"
    | "taxType";
  label: string;
  required: boolean;
  aliases: string[];
}

export function normalizeApprovalNo(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.replace(/[\s\-]+/g, "").trim();
}

export function extractOfficial24DigitApprovalNo(
  raw: string | null | undefined
): string | null {
  const normalized = normalizeApprovalNo(raw);
  return /^\d{24}$/.test(normalized) ? normalized : null;
}

const HOMETAX_COLUMNS: ColumnSpec[] = [
  {
    field: "issueDate",
    label: "작성일자",
    required: true,
    aliases: ["작성일자", "발급일자", "전송일자", "일자"],
  },
  {
    field: "approvalNo",
    label: "승인번호",
    required: true,
    aliases: ["승인번호", "국세청승인번호", "전자세금계산서승인번호"],
  },
  {
    field: "supplierBizNo",
    label: "공급자사업자등록번호",
    required: true,
    aliases: [
      "공급자사업자등록번호",
      "공급자등록번호",
      "사업자등록번호",
      "사업자번호",
    ],
  },
  {
    field: "supplierName",
    label: "상호",
    required: true,
    aliases: ["상호", "상호(법인명)", "공급자상호", "업체명", "거래처명"],
  },
  {
    field: "buyerBizNo",
    label: "공급받는자사업자등록번호",
    required: false,
    aliases: ["공급받는자사업자등록번호", "공급받는자등록번호", "공급받는자번호"],
  },
  {
    field: "buyerAddress",
    label: "공급받는자주소",
    required: false,
    aliases: ["공급받는자주소", "공급받는자사업장주소", "공급받는자사업장", "주소"],
  },
  {
    field: "itemName",
    label: "품목명",
    required: false,
    aliases: ["품목명", "품목", "품명", "적요"],
  },
  {
    field: "supplyAmount",
    label: "공급가액",
    required: true,
    aliases: ["공급가액", "공급가액(원)"],
  },
  {
    field: "vatAmount",
    label: "세액",
    required: true,
    aliases: ["세액", "부가세", "부가세(원)", "VAT"],
  },
  {
    field: "totalAmount",
    label: "합계금액",
    required: false,
    aliases: ["합계금액", "합계", "총금액", "금액"],
  },
  {
    field: "taxType",
    label: "전자세금계산서종류",
    required: false,
    aliases: ["전자세금계산서종류", "종류", "분류", "과세구분", "세율구분"],
  },
];

function norm(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/\r?\n/g, "")
    .replace(/\s+/g, "")
    .trim()
    .toLowerCase();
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
    if (v instanceof Date) {
      return v.toISOString().slice(0, 10);
    }
    if ("text" in v && typeof v.text === "string") {
      return v.text.trim();
    }
  }
  return String(v).trim();
}

function cellWon(cell: ExcelJS.Cell): bigint {
  const v = cell.value;
  if (v === null || v === undefined) return 0n;
  if (typeof v === "number") return BigInt(Math.round(v));
  if (typeof v === "object" && "result" in v && typeof v.result === "number") {
    return BigInt(Math.round(v.result));
  }
  const cleaned = cellStr(cell).replace(/[₩,원\s]/g, "");
  if (!cleaned || cleaned === "-") return 0n;
  const num = Number(cleaned);
  return Number.isFinite(num) ? BigInt(Math.round(num)) : 0n;
}

function detectTaxType(
  rawType: string,
  supplyAmount: bigint,
  vatAmount: bigint
): HometaxTaxType {
  if (/영세/.test(rawType)) return "ZERO_RATED";
  if (/면세/.test(rawType)) return "EXEMPT";
  if (supplyAmount > 0n && vatAmount === 0n) return "ZERO_RATED";
  return "TAXABLE";
}

export async function parseHometaxPurchaseExcel(params: {
  buffer: Buffer | Uint8Array;
  asOf?: Date;
}): Promise<HometaxParseResult> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(params.buffer) as unknown as ExcelJS.Buffer);

  const sheet = workbook.worksheets[0];
  if (!sheet) {
    throw new HometaxValidationError({
      missingColumns: [],
      detectedHeaders: [],
      message: "홈택스 엑셀 파일에 워크시트가 존재하지 않습니다.",
    });
  }

  const maxScan = Math.min(sheet.rowCount, 15);
  let bestRow = -1;
  let bestMap = new Map<ColumnSpec["field"], number>();
  let bestHeaders: string[] = [];
  let bestReqHits = -1;

  for (let r = 1; r <= maxScan; r++) {
    const row = sheet.getRow(r);
    const map = new Map<ColumnSpec["field"], number>();
    const headers: string[] = [];

    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const text = cellStr(cell);
      if (!text) return;
      headers.push(text);
      const n = norm(text);
      for (const spec of HOMETAX_COLUMNS) {
        if (map.has(spec.field)) continue;
        if (spec.aliases.some((a) => norm(a) === n)) {
          map.set(spec.field, colNumber);
        }
      }
    });

    const reqHits = HOMETAX_COLUMNS.filter(
      (c) => c.required && map.has(c.field)
    ).length;

    if (reqHits > bestReqHits || (reqHits === bestReqHits && map.size > bestMap.size)) {
      bestReqHits = reqHits;
      bestRow = r;
      bestMap = map;
      bestHeaders = headers;
    }
  }

  const missing = HOMETAX_COLUMNS.filter(
    (c) => c.required && !bestMap.has(c.field)
  ).map((c) => c.label);

  if (bestRow === -1 || missing.length > 0) {
    throw new HometaxValidationError({
      missingColumns: missing,
      detectedHeaders: bestHeaders,
    });
  }

  const rows: HometaxInvoiceRow[] = [];
  const warnings: string[] = [];

  for (let r = bestRow + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const approvalNo = cellStr(row.getCell(bestMap.get("approvalNo")!));
    const supplierBizNo = cellStr(row.getCell(bestMap.get("supplierBizNo")!));
    const supplierName = cellStr(row.getCell(bestMap.get("supplierName")!));

    if (!approvalNo && !supplierBizNo && !supplierName) continue;
    if (/^(합계|총계|소계)$/i.test(supplierName) || /^(합계|총계)$/i.test(approvalNo)) {
      continue;
    }

    const issueDate = cellStr(row.getCell(bestMap.get("issueDate")!));
    const supplyAmount = cellWon(row.getCell(bestMap.get("supplyAmount")!));
    const vatAmount = cellWon(row.getCell(bestMap.get("vatAmount")!));
    const totalCol = bestMap.get("totalAmount");
    const totalAmount = totalCol
      ? cellWon(row.getCell(totalCol))
      : supplyAmount + vatAmount;

    if (totalCol && totalAmount !== supplyAmount + vatAmount) {
      warnings.push(
        `${r}행(${supplierName}): 합계금액(${totalAmount}) ≠ 공급가액(${supplyAmount}) + 세액(${vatAmount})`
      );
    }

    const itemCol = bestMap.get("itemName");
    const taxTypeCol = bestMap.get("taxType");
    const buyerBizCol = bestMap.get("buyerBizNo");
    const buyerAddrCol = bestMap.get("buyerAddress");
    const rawTaxType = taxTypeCol ? cellStr(row.getCell(taxTypeCol)) : "";

    rows.push({
      rowNumber: r,
      approvalNo: normalizeApprovalNo(approvalNo),
      officialApprovalNo: extractOfficial24DigitApprovalNo(approvalNo),
      issueDate,
      supplierBizNo,
      supplierName,
      buyerBizNo: buyerBizCol ? cellStr(row.getCell(buyerBizCol)) || null : null,
      buyerAddress: buyerAddrCol ? cellStr(row.getCell(buyerAddrCol)) || null : null,
      itemName: itemCol ? cellStr(row.getCell(itemCol)) || null : null,
      supplyAmount,
      vatAmount,
      totalAmount:
        totalAmount === 0n && supplyAmount !== 0n
          ? supplyAmount + vatAmount
          : totalAmount,
      taxType: detectTaxType(rawTaxType, supplyAmount, vatAmount),
    });
  }

  return {
    asOf: params.asOf ?? new Date(),
    sheetName: sheet.name,
    rows,
    warnings,
  };
}
