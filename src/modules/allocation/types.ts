export type BillingBasis = "DELIVERY" | "USAGE" | "REBILL";

export type AllocationStatus = "AUTO" | "PROPOSED" | "CONFIRMED" | "REJECTED";

export type AllocationReasonCode =
  | "EXACT_SINGLE_MATCH"
  | "EXACT_SPLIT_MATCH"
  | "UNIT_CONVERTED_MATCH"
  | "UNIT_PRICE_MISMATCH"
  | "AMBIGUOUS_MULTIPLE_PO_LINES"
  | "ALREADY_CLOSED_PO_REBILL"
  | "YIELD_OR_PARTIAL_VARIANCE"
  | "USAGE_BASIS_CANDIDATE"
  | "FREE_BUNDLED_ITEM"
  | "UNMATCHED_STATEMENT_LINE";

export interface UnitConversionRule {
  vendorKey?: string | null;
  itemId?: string | null;
  itemKeyword?: string | null;
  poUnit: string;
  statementUnit: string;
  factor: number; // 1 poUnit = factor * statementUnit (e.g., 1 통 = 18 kg)
}

export interface AllocatablePoLine {
  id: string;
  poNumber: string;
  lineCode: string;
  vendorId: string;
  vendorName: string;
  orderDate: string;
  requestedDeliveryDate?: string | null;
  itemId?: string | null;
  itemName: string;
  itemCode?: string | null;
  unit: string;
  orderQty: number;
  unitPrice: number;
  priorConfirmedPoQty: number;
  closedShortageQty: number;
  sourceClosingTag?: string | null;
  sourceSheetName?: string | null;
  sourceRowNumber?: number | null;
}

export interface AllocatableStatementLine {
  id: string;
  yearMonth: string;
  vendorId: string;
  vendorName: string;
  billingBasis: BillingBasis;
  itemId?: string | null;
  itemName: string;
  rawItemName?: string | null;
  itemCode?: string | null;
  unit: string;
  billedQty: number;
  billedUnitPrice: number;
  billedSupplyAmount: bigint;
  paymentType: "PAID" | "FREE";
  taxType?: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
  note?: string | null;
}

export interface AllocationCandidate {
  poLine: AllocatablePoLine;
  itemMatchScore: number;
  totalScore: number;
  conversionFactor: number;
  unitConverted: boolean;
  poUnitQty: number;
  billedPoUnitPrice: number;
  unitPriceMatched: boolean;
  remainingPoQty: number;
  isAlreadyClosed: boolean;
}

export interface GeneratedAllocation {
  statementLineId: string;
  poLineId: string | null;
  statementQty: number;
  conversionFactor: number;
  poUnitQty: number;
  poUnitPriceSnapshot: number | null;
  billedPoUnitPrice: number;
  unitPriceMatched: boolean;
  allocatedSupplyAmount: bigint;
  status: "AUTO" | "PROPOSED";
  matchScore: number;
  reasons: AllocationReasonCode[];
  explanation: string;
}

export interface ExcelTagWritebackItem {
  sheetName: string;
  rowNumber: number;
  tagText: string;
}

export interface ExcelAllocationReviewRow {
  vendorName: string;
  itemName: string;
  poNumber?: string | null;
  billedQty: number;
  billedSupplyAmount: bigint;
  status: string;
  reasons: string;
  explanation?: string | null;
}
