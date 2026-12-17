export const ECOUNT_PO_UPLOAD_TEMPLATE_VERSION = "ecount-po-upload-v1";
export const ECOUNT_PO_UPLOAD_SHEET_NAME = "발주서";

/**
 * Exact 23-column display header order from ECOUNT 발주서입력 Excel template (A~W).
 */
export const ECOUNT_PO_UPLOAD_HEADERS = [
  "일자",       // A
  "순번",       // B (max 4)
  "거래처코드", // C (max 30)
  "거래처명",   // D (max 100)
  "담당자",     // E (max 30)
  "입고창고",   // F (max 5)
  "거래유형",   // G (21 과세 / 22 영세율)
  "통화",       // H
  "환율",       // I
  "납기일자",   // J (YYYYMMDD)
  "참조",       // K (발주번호, max 200)
  "품목코드",   // L (max 20)
  "품목명",     // M (max 100)
  "규격",       // N (max 100)
  "PACK",       // O (수량, 소수 6자리 허용)
  "단가",       // P (정수)
  "외화금액",   // Q
  "공급가액",   // R (정수)
  "부가세",     // S (정수)
  "적요",       // T (발주번호-라인, max 200)
  "관리항목",   // U
  "CT",         // V (공란)
  "PCS",        // W (공란)
] as const;
