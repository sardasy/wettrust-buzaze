import ExcelJS from "exceljs";
import {
  ECOUNT_PO_UPLOAD_HEADERS,
  ECOUNT_PO_UPLOAD_SHEET_NAME,
  ECOUNT_PO_UPLOAD_TEMPLATE_VERSION,
} from "../templates/purchase-order-upload-v1";
import type {
  EcountPurchaseOrderUploadRow,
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

export async function writeEcountPurchaseOrderExcel(params: {
  rows: EcountPurchaseOrderUploadRow[];
  config: EcountUploadConfig;
}): Promise<EcountUploadWriteResult> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(ECOUNT_PO_UPLOAD_SHEET_NAME);

  // Row 1: exact 23-column display headers
  ws.addRow([...ECOUNT_PO_UPLOAD_HEADERS]);

  let totalSupplyAmount = 0n;
  let totalVatAmount = 0n;

  params.rows.forEach((row, index) => {
    const rowIdx = index + 1;
    const warehouseCode = row.warehouseCode ?? params.config.warehouseCode;
    validateCommonUploadRow({
      rowIdx,
      date: row.orderDate,
      sequenceNo: row.sequenceNo,
      ecountVendorCode: row.ecountVendorCode,
      vendorName: row.vendorName,
      ecountItemCode: row.ecountItemCode,
      itemName: row.itemName,
      config: { ...params.config, warehouseCode },
    });

    const orderDate = formatYYYYMMDD(row.orderDate, `${rowIdx}행 일자`);
    const deliveryDate = row.requestedDeliveryDate
      ? formatYYYYMMDD(row.requestedDeliveryDate, `${rowIdx}행 납기일자`)
      : "";
    const reference = row.poNumber.trim();
    validateMaxLength(reference, 200, "참조(K열)", rowIdx);

    const poNo = row.poNumber.trim();
    const lineCode = row.lineCode.trim();
    const baseRemark =
      lineCode === poNo || lineCode.startsWith(`${poNo}-`)
        ? lineCode
        : `${poNo}-${lineCode}`;
    const { integerUnitPrice, remark } = resolveUnitPriceAndRemark({
      unitPrice: row.unitPrice,
      baseRemark,
      policy: params.config.decimalUnitPricePolicy,
    });
    validateMaxLength(remark, 200, "적요(T열)", rowIdx);

    const tradeType =
      row.taxType === "ZERO_RATED" || row.taxType === "EXEMPT"
        ? params.config.zeroRatedTradeType
        : params.config.taxableTradeType;

    const packQty = normalizePackQuantity(row.quantity, rowIdx);

    totalSupplyAmount += row.supplyAmount;
    totalVatAmount += row.vatAmount;

    ws.addRow([
      orderDate,                         // A: 일자
      row.sequenceNo,                    // B: 순번
      row.ecountVendorCode.trim(),       // C: 거래처코드
      row.vendorName,                    // D: 거래처명
      params.config.managerCode,         // E: 담당자
      warehouseCode,                     // F: 입고창고
      tradeType,                         // G: 거래유형
      "",                                // H: 통화
      "",                                // I: 환율
      deliveryDate,                      // J: 납기일자
      reference,                         // K: 참조 (발주번호)
      row.ecountItemCode.trim(),         // L: 품목코드
      row.itemName,                      // M: 품목명
      row.spec ?? "",                    // N: 규격
      packQty,                           // O: PACK (수량)
      integerUnitPrice,                  // P: 단가 (정수)
      "",                                // Q: 외화금액
      Number(row.supplyAmount),          // R: 공급가액 (정수)
      Number(row.vatAmount),             // S: 부가세 (정수)
      remark,                            // T: 적요 (발주번호-라인)
      "",                                // U: 관리항목
      "",                                // V: CT (공란)
      "",                                // W: PCS (공란)
    ]);
  });

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());

  return {
    templateVersion: ECOUNT_PO_UPLOAD_TEMPLATE_VERSION,
    sheetName: ECOUNT_PO_UPLOAD_SHEET_NAME,
    headers: [...ECOUNT_PO_UPLOAD_HEADERS],
    rowCount: params.rows.length,
    totalSupplyAmount,
    totalVatAmount,
    buffer,
  };
}
