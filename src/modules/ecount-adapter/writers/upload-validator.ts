import {
  EcountUploadValidationError,
  type DecimalUnitPricePolicy,
  type EcountUploadConfig,
} from "../types";

export function formatYYYYMMDD(rawDate: string | null | undefined, fieldLabel: string): string {
  if (!rawDate) return "";
  const digits = rawDate.replace(/[\s\-./]/g, "").trim();
  if (!/^\d{8}$/.test(digits)) {
    throw new EcountUploadValidationError(
      `${fieldLabel} 날짜 형식이 올바르지 않습니다(YYYYMMDD 필수): "${rawDate}"`
    );
  }
  return digits;
}

export function validateMaxLength(
  value: string,
  maxLen: number,
  fieldLabel: string,
  rowIdx: number
) {
  if (value.length > maxLen) {
    throw new EcountUploadValidationError(
      `${rowIdx}행 ${fieldLabel} 길이 초과 (${value.length}자 > 최대 ${maxLen}자): "${value.slice(0, 30)}..."`
    );
  }
}

export function normalizePackQuantity(qty: number, rowIdx: number): number {
  if (!Number.isFinite(qty)) {
    throw new EcountUploadValidationError(`${rowIdx}행 PACK 수량이 유효한 숫자가 아닙니다.`);
  }
  // Allow up to 6 decimal places
  return Number(qty.toFixed(6));
}

export function resolveUnitPriceAndRemark(params: {
  unitPrice: number;
  baseRemark: string;
  policy: DecimalUnitPricePolicy;
}): {
  integerUnitPrice: number;
  remark: string;
} {
  const isDecimal = !Number.isInteger(params.unitPrice);
  if (!isDecimal) {
    return {
      integerUnitPrice: Math.round(params.unitPrice),
      remark: params.baseRemark,
    };
  }

  const originalNote = `원단가 ${params.unitPrice}원`;
  const remark = params.baseRemark
    ? `${params.baseRemark} (${originalNote})`
    : originalNote;

  if (params.policy === "ZERO_PRICE") {
    return { integerUnitPrice: 0, remark };
  }
  // Default: ROUND_AND_NOTE
  return { integerUnitPrice: Math.round(params.unitPrice), remark };
}

export function validateCommonUploadRow(params: {
  rowIdx: number;
  date: string;
  sequenceNo: string;
  ecountVendorCode: string | null | undefined;
  vendorName: string;
  ecountItemCode: string | null | undefined;
  itemName: string;
  config: EcountUploadConfig;
}) {
  const { rowIdx, config } = params;

  if (!params.ecountVendorCode || !params.ecountVendorCode.trim()) {
    throw new EcountUploadValidationError(
      `${rowIdx}행 거래처코드(ecountVendorCode) 누락으로 파일 생성 차단: 업체 "${params.vendorName}"`
    );
  }
  if (!params.ecountItemCode || !params.ecountItemCode.trim()) {
    throw new EcountUploadValidationError(
      `${rowIdx}행 품목코드(ecountItemCode) 누락으로 파일 생성 차단: 품목 "${params.itemName}"`
    );
  }

  formatYYYYMMDD(params.date, `${rowIdx}행 일자`);
  validateMaxLength(params.sequenceNo, 4, "순번", rowIdx);
  validateMaxLength(params.ecountVendorCode.trim(), 30, "거래처코드", rowIdx);
  validateMaxLength(params.vendorName, 100, "거래처명", rowIdx);
  validateMaxLength(config.managerCode, 30, "담당자", rowIdx);
  validateMaxLength(config.warehouseCode, 5, "입고창고(창고코드)", rowIdx);
  validateMaxLength(params.ecountItemCode.trim(), 20, "품목코드", rowIdx);
  validateMaxLength(params.itemName, 100, "품목명", rowIdx);
}
