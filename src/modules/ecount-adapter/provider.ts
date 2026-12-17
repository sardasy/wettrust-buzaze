import { readEcountPurchaseReportExcel } from "./readers/purchase-report-reader";
import { writeEcountPurchaseOrderExcel } from "./writers/purchase-order-writer";
import { writeEcountPurchaseReceiptExcel } from "./writers/purchase-receipt-writer";
import type {
  EcountProvider,
  EcountPurchaseOrderUploadRow,
  EcountPurchaseReceiptUploadRow,
  EcountPurchaseReportResult,
  EcountUploadConfig,
  EcountUploadWriteResult,
} from "./types";

export class ExcelEcountProvider implements EcountProvider {
  public readonly mode = "excel" as const;

  async readMonthlyPurchaseReport(input: {
    buffer: Buffer | Uint8Array;
    asOf?: Date;
  }): Promise<EcountPurchaseReportResult> {
    return readEcountPurchaseReportExcel({
      buffer: input.buffer,
      asOf: input.asOf,
    });
  }

  async writePurchaseOrderUpload(input: {
    rows: EcountPurchaseOrderUploadRow[];
    config: EcountUploadConfig;
  }): Promise<EcountUploadWriteResult> {
    return writeEcountPurchaseOrderExcel(input);
  }

  async writePurchaseReceiptUpload(input: {
    rows: EcountPurchaseReceiptUploadRow[];
    config: EcountUploadConfig;
  }): Promise<EcountUploadWriteResult> {
    return writeEcountPurchaseReceiptExcel(input);
  }
}

export function createEcountProvider(): EcountProvider {
  return new ExcelEcountProvider();
}
