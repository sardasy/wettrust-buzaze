import ExcelJS from "exceljs";
import { ECOUNT_PURCHASE_REPORT_V1 } from "../templates/purchase-report-v1";
import {
  EcountTemplateValidationError,
  type EcountColumnRule,
  type EcountPurchaseReportResult,
  type EcountPurchaseRow,
  type EcountTemplateSpec,
} from "../types";

function normalizeHeader(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/\r?\n/g, "")
    .replace(/\s+/g, "")
    .trim()
    .toLowerCase();
}

function cellToString(cell: ExcelJS.Cell): string {
  const val = cell.value;
  if (val === null || val === undefined) return "";
  if (typeof val === "object") {
    if ("result" in val && val.result !== undefined && val.result !== null) {
      return String(val.result).trim();
    }
    if ("richText" in val && Array.isArray(val.richText)) {
      return val.richText.map((t) => t.text).join("").trim();
    }
    if (val instanceof Date) {
      return val.toISOString().slice(0, 10);
    }
    if ("text" in val && typeof val.text === "string") {
      return val.text.trim();
    }
  }
  return String(val).trim();
}

function cellToNumber(cell: ExcelJS.Cell): number {
  const val = cell.value;
  if (val === null || val === undefined) return 0;
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (typeof val === "object" && "result" in val && typeof val.result === "number") {
    return Number.isFinite(val.result) ? val.result : 0;
  }
  const str = cellToString(cell).replace(/[₩,원\s]/g, "");
  if (!str || str === "-") return 0;
  const parsed = Number(str);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toWonBigInt(n: number): bigint {
  return BigInt(Math.round(n));
}

function isSummaryRow(vendorName: string, itemName: string): boolean {
  const combined = `${vendorName} ${itemName}`.trim();
  if (!combined) return true;
  return /(^합계$|소계$|총계$|금액\s*합계|TOTAL)/i.test(vendorName.trim()) ||
    /(^합계$|소계$|총계$)/i.test(itemName.trim());
}

function findHeaderRow(
  sheet: ExcelJS.Worksheet,
  spec: EcountTemplateSpec
): {
  headerRowNumber: number;
  columnMap: Map<EcountColumnRule["field"], number>;
  detectedHeaders: string[];
} {
  const maxScanRows = Math.min(sheet.rowCount, 15);
  let bestMatch: {
    headerRowNumber: number;
    columnMap: Map<EcountColumnRule["field"], number>;
    detectedHeaders: string[];
    requiredHits: number;
    totalHits: number;
  } | null = null;

  for (let r = 1; r <= maxScanRows; r++) {
    const row = sheet.getRow(r);
    const colMap = new Map<EcountColumnRule["field"], number>();
    const detectedHeaders: string[] = [];

    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const text = cellToString(cell);
      if (!text) return;
      detectedHeaders.push(text);
      const norm = normalizeHeader(text);

      for (const rule of spec.columns) {
        if (colMap.has(rule.field)) continue;
        const matched = rule.headerAliases.some(
          (alias) => normalizeHeader(alias) === norm
        );
        if (matched) {
          colMap.set(rule.field, colNumber);
        }
      }
    });

    const requiredHits = spec.columns.filter(
      (c) => c.required && colMap.has(c.field)
    ).length;
    const totalHits = colMap.size;

    if (
      !bestMatch ||
      requiredHits > bestMatch.requiredHits ||
      (requiredHits === bestMatch.requiredHits && totalHits > bestMatch.totalHits)
    ) {
      bestMatch = {
        headerRowNumber: r,
        columnMap: colMap,
        detectedHeaders,
        requiredHits,
        totalHits,
      };
    }
  }

  if (!bestMatch || bestMatch.totalHits === 0) {
    throw new EcountTemplateValidationError({
      templateVersion: spec.version,
      missingColumns: spec.columns
        .filter((c) => c.required)
        .map((c) => ({
          field: c.field,
          label: c.label,
          expectedHeaders: c.headerAliases,
        })),
      detectedHeaders: [],
      message: `ECOUNT 구매현황 엑셀에서 헤더 행을 찾을 수 없습니다 (양식: ${spec.version}).`,
    });
  }

  const missingRequired = spec.columns
    .filter((c) => c.required && !bestMatch.columnMap.has(c.field))
    .map((c) => ({
      field: c.field,
      label: c.label,
      expectedHeaders: c.headerAliases,
    }));

  if (missingRequired.length > 0) {
    throw new EcountTemplateValidationError({
      templateVersion: spec.version,
      missingColumns: missingRequired,
      detectedHeaders: bestMatch.detectedHeaders,
    });
  }

  return {
    headerRowNumber: bestMatch.headerRowNumber,
    columnMap: bestMatch.columnMap,
    detectedHeaders: bestMatch.detectedHeaders,
  };
}

export async function readEcountPurchaseReportExcel(params: {
  buffer: Buffer | Uint8Array;
  asOf?: Date;
  spec?: EcountTemplateSpec;
}): Promise<EcountPurchaseReportResult> {
  const spec = params.spec ?? ECOUNT_PURCHASE_REPORT_V1;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(params.buffer) as unknown as ExcelJS.Buffer);

  const sheet = workbook.worksheets[0];
  if (!sheet) {
    throw new EcountTemplateValidationError({
      templateVersion: spec.version,
      missingColumns: [],
      detectedHeaders: [],
      message: "엑셀 파일에 워크시트가 존재하지 않습니다.",
    });
  }

  const { headerRowNumber, columnMap } = findHeaderRow(sheet, spec);
  const rows: EcountPurchaseRow[] = [];
  const warnings: string[] = [];

  let lastVendorName = "";
  let lastBizNo: string | null = null;

  for (let r = headerRowNumber + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const vendorCol = columnMap.get("vendorName")!;
    const itemCol = columnMap.get("itemName")!;

    let vendorName = cellToString(row.getCell(vendorCol));
    const itemName = cellToString(row.getCell(itemCol));

    // Skip empty rows
    const supplyCol = columnMap.get("supplyAmount")!;
    const supplyNum = cellToNumber(row.getCell(supplyCol));
    if (!vendorName && !itemName && supplyNum === 0) {
      continue;
    }

    if (isSummaryRow(vendorName, itemName)) {
      continue;
    }

    // Handle merged / repeated vendor cells
    const bizNoCol = columnMap.get("businessRegNo");
    let businessRegNo = bizNoCol ? cellToString(row.getCell(bizNoCol)) || null : null;

    if (!vendorName && lastVendorName) {
      vendorName = lastVendorName;
      if (!businessRegNo) businessRegNo = lastBizNo;
    } else if (vendorName) {
      lastVendorName = vendorName;
      lastBizNo = businessRegNo;
    }

    const purchaseDateCol = columnMap.get("purchaseDate");
    const itemCodeCol = columnMap.get("itemCode");
    const specCol = columnMap.get("spec");
    const qtyCol = columnMap.get("quantity")!;
    const priceCol = columnMap.get("unitPrice")!;
    const vatCol = columnMap.get("vatAmount")!;
    const totalCol = columnMap.get("totalAmount");
    const remarkCol = columnMap.get("remark");

    const quantity = cellToNumber(row.getCell(qtyCol));
    const unitPrice = cellToNumber(row.getCell(priceCol));
    const supplyAmount = toWonBigInt(supplyNum);
    const vatAmount = toWonBigInt(cellToNumber(row.getCell(vatCol)));
    const totalAmount = totalCol
      ? toWonBigInt(cellToNumber(row.getCell(totalCol)))
      : supplyAmount + vatAmount;

    if (totalCol && totalAmount !== supplyAmount + vatAmount) {
      warnings.push(
        `${r}행(${vendorName} - ${itemName}): 합계(${totalAmount}) ≠ 공급가액(${supplyAmount}) + 부가세(${vatAmount})`
      );
    }

    rows.push({
      rowNumber: r,
      purchaseDate: purchaseDateCol ? cellToString(row.getCell(purchaseDateCol)) || null : null,
      vendorName,
      businessRegNo,
      ecountItemCode: itemCodeCol ? cellToString(row.getCell(itemCodeCol)) || null : null,
      itemName,
      spec: specCol ? cellToString(row.getCell(specCol)) || null : null,
      quantity,
      unitPrice,
      supplyAmount,
      vatAmount,
      totalAmount: totalAmount === 0n && supplyAmount !== 0n ? supplyAmount + vatAmount : totalAmount,
      remark: remarkCol ? cellToString(row.getCell(remarkCol)) || null : null,
    });
  }

  return {
    templateVersion: spec.version,
    asOf: params.asOf ?? new Date(),
    sheetName: sheet.name,
    rows,
    warnings,
  };
}
