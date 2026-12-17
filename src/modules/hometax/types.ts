export type HometaxTaxType = "TAXABLE" | "ZERO_RATED" | "EXEMPT";

export interface HometaxInvoiceRow {
  rowNumber: number;
  approvalNo: string;
  officialApprovalNo: string | null;
  issueDate: string;
  supplierBizNo: string;
  supplierName: string;
  buyerBizNo: string | null;
  buyerAddress: string | null;
  itemName: string | null;
  supplyAmount: bigint;
  vatAmount: bigint;
  totalAmount: bigint;
  taxType: HometaxTaxType;
}

export interface HometaxParseResult {
  asOf: Date;
  sheetName: string;
  rows: HometaxInvoiceRow[];
  warnings: string[];
}

export class HometaxValidationError extends Error {
  public readonly missingColumns: string[];
  public readonly detectedHeaders: string[];

  constructor(params: {
    missingColumns: string[];
    detectedHeaders: string[];
    message?: string;
  }) {
    super(
      params.message ??
        `홈택스 매입 전자세금계산서 엑셀 양식 검증 실패 — 누락 열: ${params.missingColumns.join(", ")}`
    );
    this.name = "HometaxValidationError";
    this.missingColumns = params.missingColumns;
    this.detectedHeaders = params.detectedHeaders;
  }
}
