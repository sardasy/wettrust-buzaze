export type ValidatedEvidenceMime =
  | "application/pdf"
  | "image/png"
  | "image/jpeg";

export interface ValidatedEvidenceContent {
  mimeType: ValidatedEvidenceMime;
  pageCount: number;
}

export class EvidenceValidationError extends Error {
  readonly status: number;
  constructor(
    public readonly code:
      | "EMPTY_FILE"
      | "UNSUPPORTED_FILE_TYPE"
      | "ENCRYPTED_PDF"
      | "CORRUPT_PDF",
    message: string,
    status = 400
  ) {
    super(message);
    this.name = "EvidenceValidationError";
    this.status = status;
  }
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isPng(buf: Buffer): boolean {
  return buf.length >= 24 && buf.subarray(0, 8).equals(PNG_MAGIC);
}

function isJpeg(buf: Buffer): boolean {
  return (
    buf.length >= 12 &&
    buf[0] === 0xff &&
    buf[1] === 0xd8 &&
    buf[2] === 0xff
  );
}

/**
 * 조각 2 #3: 확장자가 아니라 파일 바이너리 내용(매직 바이트·PDF 구조)으로 판별한다.
 * - PDF / PNG / JPG만 허용
 * - 암호가 걸린 PDF(/Encrypt) 또는 손상된 PDF(%%EOF 누락, 페이지 0개) 거부
 */
export function validateEvidenceBytes(input: Buffer | Uint8Array): ValidatedEvidenceContent {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length === 0) {
    throw new EvidenceValidationError("EMPTY_FILE", "빈 파일은 증빙으로 첨부할 수 없습니다.");
  }

  if (isPng(buf)) {
    return { mimeType: "image/png", pageCount: 1 };
  }
  if (isJpeg(buf)) {
    return { mimeType: "image/jpeg", pageCount: 1 };
  }

  // Check PDF magic header within first 16 bytes
  const head = buf.subarray(0, Math.min(buf.length, 32)).toString("latin1");
  const pdfIdx = head.indexOf("%PDF-");
  if (pdfIdx < 0 || pdfIdx > 16) {
    throw new EvidenceValidationError(
      "UNSUPPORTED_FILE_TYPE",
      "PDF, PNG, JPG 파일만 증빙으로 첨부할 수 있습니다 (확장자가 아닌 파일 내용 기준)."
    );
  }

  const latin = buf.toString("latin1");
  if (!latin.includes("%%EOF")) {
    throw new EvidenceValidationError(
      "CORRUPT_PDF",
      "손상된 PDF 파일입니다(EOF 마커 누락)."
    );
  }

  // Detect encrypted PDF (/Encrypt dictionary key in trailer/xref/objects)
  if (/\/Encrypt\b/.test(latin)) {
    throw new EvidenceValidationError(
      "ENCRYPTED_PDF",
      "암호가 설정된 PDF는 증빙으로 첨부할 수 없습니다. 암호를 해제한 뒤 업로드해 주세요."
    );
  }

  // Count /Type /Page (excluding /Type /Pages)
  const pageMatches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  const pageCount = pageMatches ? pageMatches.length : 0;
  if (pageCount <= 0) {
    throw new EvidenceValidationError(
      "CORRUPT_PDF",
      "손상되었거나 유효한 페이지(/Type /Page)가 없는 PDF입니다."
    );
  }

  return {
    mimeType: "application/pdf",
    pageCount,
  };
}
