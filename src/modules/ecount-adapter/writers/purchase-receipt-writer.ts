import ExcelJS from "exceljs";
import {
  ECOUNT_PURCHASE_UPLOAD_HEADERS,
  ECOUNT_PURCHASE_UPLOAD_SHEET_NAME,
  ECOUNT_PURCHASE_UPLOAD_TEMPLATE_VERSION,
} from "../templates/purchase-receipt-upload-v1";
import type {
  EcountPurchaseReceiptUploadRow,
  EcountUploadConfig,
  EcountUploadWriteResult,
} from "../types";
import {
  formatYYYYMMDD,
  normalizePackQuantity,
  resolveUnitPriceAndRemark,
  validateCommonUploadRow,
  validateMaxLength,
} from "./upload-validator";

export async function writeEcountPurchaseReceiptExcel(params: {
  rows: EcountPurchaseReceiptUploadRow[];
  config: EcountUploadConfig;
}): Promise<EcountUploadWriteResult> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(ECOUNT_PURCHASE_UPLOAD_SHEET_NAME);

  // Row 1: exact 22-column display headers
  ws.addRow([...ECOUNT_PURCHASE_UPLOAD_HEADERS]);

  let totalSupplyAmount = 0n;
  let totalVatAmount = 0n;

  params.rows.forEach((row, index) => {
    const rowIdx = index + 1;
    validateCommonUploadRow({
      rowIdx,
      date: row.receiptDate,
      sequenceNo: row.sequenceNo,
      ecountVendorCode: row.ecountVendorCode,
      vendorName: row.vendorName,
      ecountItemCode: row.ecountItemCode,
      itemName: row.itemName,
      config: params.config,
    });

    const receiptDate = formatYYYYMMDD(row.receiptDate, `${rowIdx}행 일자`);
    const poNo = row.poNumber.trim();
    const lineCode = row.lineCode.trim();
    const lineRef =
      lineCode === poNo || lineCode.startsWith(`${poNo}-`)
        ? lineCode
        : `${poNo}-${lineCode}`;
    const baseRemark = `${lineRef}/${row.receiptCode.trim()}`;
    const { integerUnitPrice, remark } = resolveUnitPriceAndRemark({
      unitPrice: row.unitPrice,
      baseRemark,
      policy: params.config.decimalUnitPricePolicy,
    });
    validateMaxLength(remark, 200, "적요(S열)", rowIdx);
    if (row.lotNo) validateMaxLength(row.lotNo, 100, "로트번호(T열)", rowIdx);
    if (row.expiryDate) validateMaxLength(row.expiryDate, 100, "유효기간(U열)", rowIdx);

    const tradeType =
      row.taxType === "ZERO_RATED" || row.taxType === "EXEMPT"
        ? params.config.zeroRatedTradeType
        : params.config.taxableTradeType;

    const packQty = normalizePackQuantity(row.quantity, rowIdx);

    totalSupplyAmount += row.supplyAmount;
    totalVatAmount += row.vatAmount;

    ws.addRow([
      receiptDate,                       // A: 일자
      row.sequenceNo,                    // B: 순번
      row.ecountVendorCode.trim(),       // C: 거래처코드
      row.vendorName,                    // D: 거래처명
      params.config.managerCode,         // E: 담당자
      params.config.warehouseCode,       // F: 입고창고
      tradeType,                         // G: 거래유형
      "",                                // H: 통화
      "",                                // I: 환율
      row.ecountItemCode.trim(),         // J: 품목코드
      row.itemName,                      // K: 품목명
      row.spec ?? "",                    // L: 규격
      packQty,                           // M: PACK (수량)
      "",                                // N: PCS (공란)
      integerUnitPrice,                  // O: 단가 (정수)
      "",                                // P: 외화금액
      Number(row.supplyAmount),          // Q: 공급가액 (정수)
      Number(row.vatAmount),             // R: 부가세 (정수)
      remark,                            // S: 적요 (발주번호-라인/입고번호)
      row.lotNo ?? "",                   // T: 로트번호
      row.expiryDate ?? "",              // U: 유효기간
      "",                                // V: 관리항목
    ]);
  });

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());

  return {
    templateVersion: ECOUNT_PURCHASE_UPLOAD_TEMPLATE_VERSION,
    sheetName: ECOUNT_PURCHASE_UPLOAD_SHEET_NAME,
    headers: [...ECOUNT_PURCHASE_UPLOAD_HEADERS],
    rowCount: params.rows.length,
    totalSupplyAmount,
    totalVatAmount,
    buffer,
  };
}
