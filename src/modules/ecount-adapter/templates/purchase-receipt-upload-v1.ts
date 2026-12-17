export const ECOUNT_PURCHASE_UPLOAD_TEMPLATE_VERSION = "ecount-purchase-upload-v1";
export const ECOUNT_PURCHASE_UPLOAD_SHEET_NAME = "구매입력";

/**
 * Exact 22-column display header order from ECOUNT 구매입력 Excel template (A~V).
 */
export const ECOUNT_PURCHASE_UPLOAD_HEADERS = [
  "일자",       // A (YYYYMMDD)
  "순번",       // B (max 4)
  "거래처코드", // C (max 30)
  "거래처명",   // D (max 100)
  "담당자",     // E (max 30)
  "입고창고",   // F (max 5)
  "거래유형",   // G (21 과세 / 22 영세율)
  "통화",       // H
  "환율",       // I
  "품목코드",   // J (max 20)
  "품목명",     // K (max 100)
  "규격",       // L (max 100)
  "PACK",       // M (수량, 소수 6자리 허용)
  "PCS",        // N (공란)
  "단가",       // O (정수)
  "외화금액",   // P
  "공급가액",   // Q (정수)
  "부가세",     // R (정수)
  "적요",       // S (발주번호-라인/입고번호, max 200)
  "로트번호",   // T (max 100)
  "유효기간",   // U (max 100)
  "관리항목",   // V
] as const;
