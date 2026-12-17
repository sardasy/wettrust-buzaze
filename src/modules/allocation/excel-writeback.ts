import ExcelJS from "exceljs";
import type { ExcelAllocationReviewRow, ExcelTagWritebackItem } from "./types";

function detectClosingTagColumn(ws: ExcelJS.Worksheet): number {
  const maxScan = Math.min(ws.rowCount, 25);
  for (let r = 1; r <= maxScan; r++) {
    const row = ws.getRow(r);
    let orderDateCol = 0;
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const text = String(cell.value ?? "").replace(/\s+/g, "");
      if (text === "일자" || text === "발주일" || text === "발주일자") {
        orderDateCol = colNumber;
      }
    });
    if (orderDateCol > 1) {
      return orderDateCol - 1;
    }
  }
  return 4; // Default Column D in 2026 cumulative PO Excel
}

/**
 * ADR-001 Excel Write-Back:
 * Stamps closing tags (e.g. "11월마감" or "11월부분(1,280/1,920)") onto the original
 * cumulative PO Excel without disturbing formulas/styles, and appends a review sheet.
 */
export async function writeClosingTagsToPoExcel(params: {
  buffer: Buffer | Uint8Array;
  yearMonth: string;
  tagWritebacks: ExcelTagWritebackItem[];
  reviewRows?: ExcelAllocationReviewRow[];
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ab = params.buffer.buffer.slice(
    params.buffer.byteOffset,
    params.buffer.byteOffset + params.buffer.byteLength
  );
  await wb.xlsx.load(ab as ArrayBuffer);

  const tagColCache = new Map<string, number>();

  for (const item of params.tagWritebacks) {
    const ws = wb.getWorksheet(item.sheetName);
    if (!ws) continue;
    let tagCol = tagColCache.get(item.sheetName);
    if (!tagCol) {
      tagCol = detectClosingTagColumn(ws);
      tagColCache.set(item.sheetName, tagCol);
    }
    const cell = ws.getRow(item.rowNumber).getCell(tagCol);
    cell.value = item.tagText;
  }

  const reviewSheetName = `배분검토_${params.yearMonth}`.slice(0, 31);
  const existingReview = wb.getWorksheet(reviewSheetName);
  if (existingReview) {
    wb.removeWorksheet(existingReview.id);
  }
  const reviewSheet = wb.addWorksheet(reviewSheetName);
  reviewSheet.columns = [
    { header: "업체명", key: "vendorName", width: 20 },
    { header: "명세서 품목명", key: "itemName", width: 38 },
    { header: "연결 발주번호", key: "poNumber", width: 22 },
    { header: "청구수량", key: "billedQty", width: 14 },
    { header: "공급가액(원)", key: "supplyAmount", width: 16 },
    { header: "배분상태", key: "status", width: 14 },
    { header: "판정사유코드", key: "reasons", width: 30 },
    { header: "상세근거", key: "explanation", width: 48 },
  ];
  reviewSheet.getRow(1).font = { bold: true };

  for (const r of params.reviewRows ?? []) {
    reviewSheet.addRow({
      vendorName: r.vendorName,
      itemName: r.itemName,
      poNumber: r.poNumber ?? "-",
      billedQty: r.billedQty,
      supplyAmount: Number(r.billedSupplyAmount),
      status: r.status,
      reasons: r.reasons,
      explanation: r.explanation ?? "",
    });
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}
