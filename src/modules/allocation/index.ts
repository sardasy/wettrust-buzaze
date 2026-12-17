export {
  computePoLineRemainingQty,
  resolveUnitConversion,
  scoreStatementLineCandidates,
} from "./matcher";

export {
  decideAllocationsForStatementLine,
  runAllocationBatch,
} from "./policy";

export { writeClosingTagsToPoExcel } from "./excel-writeback";

export {
  getMonthlyConfirmedAllocationTotals,
  summarizeConfirmedAllocationsByVendor,
  type ConfirmedAllocationSummaryInput,
  type ConfirmedVendorAllocationSummary,
} from "./readonly";

export {
  decideAllocation,
  executeMonthlyAllocation,
  exportWritebackPoExcel,
  listAllocations,
} from "./service";

export type {
  AllocatablePoLine,
  AllocatableStatementLine,
  AllocationCandidate,
  AllocationReasonCode,
  AllocationStatus,
  BillingBasis,
  ExcelAllocationReviewRow,
  ExcelTagWritebackItem,
  GeneratedAllocation,
  UnitConversionRule,
} from "./types";
