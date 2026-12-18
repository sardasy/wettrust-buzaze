export interface EcountColumnRule {
  field:
    | "purchaseDate"
    | "vendorName"
    | "businessRegNo"
    | "itemCode"
    | "itemName"
    | "spec"
    | "quantity"
    | "unitPrice"
    | "supplyAmount"
    | "vatAmount"
    | "totalAmount"
    | "remark";
  label: string;
  required: boolean;
  headerAliases: string[];
}

export interface EcountTemplateSpec {
  version: string;
  name: string;
  columns: EcountColumnRule[];
}

export interface EcountPurchaseRow {
  rowNumber: number;
  purchaseDate: string | null;
  vendorName: string;
  businessRegNo: string | null;
  ecountItemCode: string | null;
  itemName: string;
  spec: string | null;
  quantity: number;
  unitPrice: number;
  supplyAmount: bigint;
  vatAmount: bigint;
  totalAmount: bigint;
  remark: string | null;
}

export interface EcountPurchaseReportResult {
  templateVersion: string;
  asOf: Date;
  sheetName: string;
  rows: EcountPurchaseRow[];
  warnings: string[];
}

export class EcountTemplateValidationError extends Error {
  public readonly templateVersion: string;
  public readonly missingColumns: { field: string; label: string; expectedHeaders: string[] }[];
  public readonly detectedHeaders: string[];

  constructor(params: {
    templateVersion: string;
    missingColumns: { field: string; label: string; expectedHeaders: string[] }[];
    detectedHeaders: string[];
    message?: string;
  }) {
    const missingDesc = params.missingColumns
      .map((c) => `"${c.label}" (허용 열 이름: ${c.expectedHeaders.join(", ")})`)
      .join("; ");
    super(
      params.message ??
        `ECOUNT 구매현황 엑셀 양식(${params.templateVersion}) 검증 실패 — 누락 또는 불일치 열: ${missingDesc}`
    );
    this.name = "EcountTemplateValidationError";
    this.templateVersion = params.templateVersion;
    this.missingColumns = params.missingColumns;
    this.detectedHeaders = params.detectedHeaders;
  }
}

export type DecimalUnitPricePolicy = "ROUND_AND_NOTE" | "ZERO_PRICE";

export interface EcountUploadConfig {
  warehouseCode: string;
  managerCode: string;
  taxableTradeType: string;
  zeroRatedTradeType: string;
  decimalUnitPricePolicy: DecimalUnitPricePolicy;
}

export interface EcountPurchaseOrderUploadRow {
  orderDate: string;
  sequenceNo: string;
  poNumber: string;
  lineCode: string;
  ecountVendorCode: string;
  vendorName: string;
  requestedDeliveryDate?: string | null;
  warehouseCode?: string;
  ecountItemCode: string;
  itemName: string;
  spec?: string | null;
  quantity: number;
  unitPrice: number;
  supplyAmount: bigint;
  vatAmount: bigint;
  taxType: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
}

export interface EcountPurchaseReceiptUploadRow {
  receiptDate: string;
  sequenceNo: string;
  poNumber: string;
  lineCode: string;
  receiptCode: string;
  ecountVendorCode: string;
  vendorName: string;
  ecountItemCode: string;
  itemName: string;
  spec?: string | null;
  quantity: number;
  unitPrice: number;
  supplyAmount: bigint;
  vatAmount: bigint;
  taxType: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
  lotNo?: string | null;
  expiryDate?: string | null;
}

export interface EcountUploadWriteResult {
  templateVersion: string;
  sheetName: string;
  headers: string[];
  rowCount: number;
  totalSupplyAmount: bigint;
  totalVatAmount: bigint;
  buffer: Buffer;
}

export class EcountUploadValidationError extends Error {
  public readonly code = "ECOUNT_UPLOAD_VALIDATION_ERROR" as const;

  constructor(message: string) {
    super(message);
    this.name = "EcountUploadValidationError";
  }
}

/**
 * Abstraction for ECOUNT integration.
 * Slice 1 & 2 use ExcelEcountProvider; once ECOUNT Open API is enabled,
 * swap to ApiEcountProvider behind this same interface.
 */
export interface EcountProvider {
  readonly mode: "excel" | "api";
  readMonthlyPurchaseReport(input: {
    buffer: Buffer | Uint8Array;
    asOf?: Date;
  }): Promise<EcountPurchaseReportResult>;
  writePurchaseOrderUpload(input: {
    rows: EcountPurchaseOrderUploadRow[];
    config: EcountUploadConfig;
  }): Promise<EcountUploadWriteResult>;
  writePurchaseReceiptUpload(input: {
    rows: EcountPurchaseReceiptUploadRow[];
    config: EcountUploadConfig;
  }): Promise<EcountUploadWriteResult>;
}
