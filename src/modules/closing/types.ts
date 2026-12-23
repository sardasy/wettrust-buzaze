import type {
  ExceptionCode,
  ExceptionSeverity,
  PaymentType,
  ReconciliationStatus,
  TaxType,
} from "@prisma/client";

export interface ReconcileLineInput {
  vendorId: string | null;
  vendorNameRaw: string;
  businessRegNoRaw: string | null;
  supplyAmount: bigint;
  vatAmount: bigint;
  totalAmount: bigint;
  taxType?: TaxType;
  approvalNo?: string | null;
  issueDate?: string | null;
  buyerAddress?: string | null;
}

export interface EvidenceApprovalInput {
  vendorNameRaw: string;
  businessRegNoRaw?: string | null;
  approvalNo: string;
}

export interface ReconcileExceptionDraft {
  vendorKey: string;
  vendorName: string;
  businessRegNo: string | null;
  code: ExceptionCode;
  severity: ExceptionSeverity;
  message: string;
  amountDiff: bigint;
}

export interface VendorReconciliationRow {
  vendorId: string | null;
  vendorKey: string;
  vendorName: string;
  businessRegNo: string | null;
  taxType: TaxType;
  internalCount: number;
  internalSupply: bigint;
  internalVat: bigint;
  internalTotal: bigint;
  ecountCount: number;
  ecountSupply: bigint;
  ecountVat: bigint;
  ecountTotal: bigint;
  hometaxCount: number;
  hometaxSupply: bigint;
  hometaxVat: bigint;
  hometaxTotal: bigint;
  diffEcountVsHometax: bigint;
  diffInternalVsEcount: bigint;
  diffInternalVsHometax: bigint;
  status: ReconciliationStatus;
  exceptions: ReconcileExceptionDraft[];
}

export type ReconciliationMode = "TWO_WAY" | "THREE_WAY";

export interface ReconciliationSummary {
  mode: ReconciliationMode;
  vendorCount: number;
  matchedCount: number;
  exceptionVendorCount: number;
  totalExceptions: number;
  internalSupplyTotal: bigint;
  internalVatTotal: bigint;
  internalGrandTotal: bigint;
  ecountSupplyTotal: bigint;
  ecountVatTotal: bigint;
  ecountGrandTotal: bigint;
  hometaxSupplyTotal: bigint;
  hometaxVatTotal: bigint;
  hometaxGrandTotal: bigint;
  vendors: VendorReconciliationRow[];
  exceptions: ReconcileExceptionDraft[];
}

export interface DraftListLine {
  vendorName: string;
  category: string;
  itemName: string;
  spec: string;
  quantity: number;
  unitPrice: number;
  supplyAmount: bigint;
  vatAmount: bigint;
  totalAmount: bigint;
  taxType: TaxType;
  paymentType?: PaymentType;
  note: string;
}

export interface ExclusionLogInput {
  sourceType: string;
  vendorName: string;
  itemName: string;
  quantity: number;
  supplyAmount: bigint;
  reasonCode: string;
  reasonText: string;
  evidenceNote?: string | null;
  sourceRef?: string | null;
}
