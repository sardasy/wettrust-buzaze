import fs from "node:fs";
import ExcelJS from "exceljs";
import { prisma } from "../src/lib/prisma";
import {
  decideAllocation,
  executeMonthlyAllocation,
  exportWritebackPoExcel,
  listAllocations,
} from "../src/modules/allocation";
import {
  comparePeriodWithAllocations,
  createOrGetClosingPeriod,
} from "../src/modules/closing";
import {
  commitPurchaseOrderExcelImport,
  previewPurchaseOrderExcelImport,
} from "../src/modules/procurement";
import { ingestStatementRows, type ParsedStatementRow } from "../src/modules/statement";
import { NOV_2026_LINES } from "./generate-nov2026-fixtures";

const REAL_PO_EXCEL_PATH =
  "C:/Users/wettrust/.gemini/antigravity/brain/20e360b1-6173-4962-a770-7a9d674d748b/.user_uploaded/media_1797400122237_4ece6710.xlsx";

async function main() {
  console.log("=== ADR-001 Allocation Ledger & Excel Write-Back PostgreSQL E2E ===");

  // Clean previous statement/allocation & synthetic POs so DB holds pure Excel-origin POs
  await prisma.allocation.deleteMany();
  await prisma.vendorStatement.deleteMany();
  await prisma.closingConfirmationLine.deleteMany();
  await prisma.closingConfirmation.deleteMany();
  await prisma.receipt.deleteMany();
  await prisma.purchaseOrderLine.deleteMany();
  await prisma.purchaseOrder.deleteMany();

  if (!fs.existsSync(REAL_PO_EXCEL_PATH)) {
    throw new Error(`Real cumulative PO Excel not found at ${REAL_PO_EXCEL_PATH}`);
  }
  const excelBuf = fs.readFileSync(REAL_PO_EXCEL_PATH);

  // 1) Preview & import Oct+Nov 2026 rows from real cumulative PO Excel (preserving sheetName, rowNumber, closingTag)
  const preview = await previewPurchaseOrderExcelImport({
    buffer: excelBuf,
    defaultDeliveryLocation: "코스메카코리아(주)",
  });
  const octNovRows = preview.rows.filter(
    (r) => r.orderYearMonth === "2026-10" || r.orderYearMonth === "2026-11"
  );

  // Strip pre-existing "11월마감" tags from the historical file so we test genuine pre-closing matching!
  const commitRes = await commitPurchaseOrderExcelImport({
    autoCreateMissingVendors: true,
    rows: octNovRows.map((r) => ({
      orderDate: r.orderDate,
      requestedDeliveryDate: r.requestedDeliveryDate,
      vendorId: r.vendorId,
      vendorNameRaw: r.vendorNameRaw,
      itemId: r.itemId,
      itemName: r.standardItemName || r.itemNameRaw,
      spec: r.spec,
      unit: r.unit,
      orderQty: r.orderQty,
      unitPrice: r.unitPrice,
      taxType: r.taxType,
      paymentType: r.paymentType,
      deliveryLocation: r.deliveryLocation,
      isConsigned: r.isConsigned,
      sourceSheetName: r.sheetName,
      sourceRowNumber: r.rowNumber,
      sourceClosingTag:
        r.closingTag && r.closingTag.startsWith("11월") ? null : r.closingTag,
      note: r.note,
    })),
  });
  console.log(
    `1) Imported Oct/Nov POs from real Excel: orders=${commitRes.createdOrderCount}, lines=${commitRes.createdLineCount}`
  );

  // 2) Ingest all 53 November 2026 statement lines
  const stmtRows: ParsedStatementRow[] = NOV_2026_LINES.map((l, idx) => {
    const supply = BigInt(Math.round(l.quantity * l.unitPrice));
    const vat = l.zeroRated ? 0n : (supply * 10n + 50n) / 100n;
    const vName = l.vendor.replace(/\n/g, "");
    const unit =
      vName === "메디트리"
        ? "kg"
        : vName === "청주씨엠씨"
        ? "R/L"
        : l.spec || "ea";
    return {
      rowNumber: idx + 2,
      vendorNameRaw: vName,
      businessRegNoRaw: l.bizNo,
      category: l.category,
      rawItemName: l.rawItemName ?? l.itemName,
      spec: l.spec,
      unit,
      billedQty: l.quantity,
      billedUnitPrice: l.unitPrice,
      billedSupplyAmount: supply,
      billedVatAmount: vat,
      billedTotalAmount: supply + vat,
      taxType: l.zeroRated ? "ZERO_RATED" : "TAXABLE",
      paymentType: l.paymentType ?? "PAID",
      note: l.note ?? null,
    };
  });

  const ingested = await ingestStatementRows({
    yearMonth: "2026-11",
    sourceFileName: "11월_부자재_리스트.xlsx",
    rows: stmtRows,
  });
  console.log(
    `2) Ingested Nov 2026 statements: vendors=${ingested.statementCount}, lines=${ingested.lineCount}`
  );

  // 3) Run ADR-001 automatic allocation batch
  const batchRes = await executeMonthlyAllocation("2026-11");
  console.log(
    `3) Allocation batch result: total=${batchRes.totalAllocations}, AUTO=${batchRes.autoCount}, PROPOSED=${batchRes.proposedCount}`
  );
  if (batchRes.autoCount === 0 || batchRes.proposedCount === 0) {
    throw new Error("Expected both deterministic AUTO matches and PROPOSED human-review items");
  }

  // Verify Meditree 3통 <-> 54kg unit conversion matched AUTO in live DB!
  const allAllocs = await listAllocations("2026-11");
  const meditreeAlloc = allAllocs.find(
    (a) => a.statementLine.vendorNameRaw === "메디트리"
  );
  if (
    !meditreeAlloc ||
    meditreeAlloc.status !== "AUTO" ||
    Number(meditreeAlloc.conversionFactor) !== 18 ||
    Number(meditreeAlloc.poUnitQty) !== 3
  ) {
    throw new Error(
      `Meditree unit conversion check failed: ${JSON.stringify(
        meditreeAlloc,
        (_, v) => (typeof v === "bigint" ? v.toString() : v)
      )}`
    );
  }
  console.log("   - Meditree 3통 <-> 54kg (1:18) unit conversion AUTO match PASS");

  // Verify CNM Tech routed to USAGE_BASIS_CANDIDATE (PROPOSED)
  const cnmAllocs = allAllocs.filter(
    (a) => a.statementLine.vendorNameRaw === "씨엔엠테크"
  );
  if (
    cnmAllocs.length !== 2 ||
    !cnmAllocs.every(
      (a) => a.status === "PROPOSED" && a.reasons.includes("USAGE_BASIS_CANDIDATE")
    )
  ) {
    throw new Error("CNM Tech USAGE basis check failed");
  }
  console.log("   - CNM Tech USAGE billingBasis branch PASS");

  // 4) Confirm all PROPOSED allocations & verify closing cross-check === 138,955,482 KRW
  for (const a of allAllocs) {
    if (a.status === "PROPOSED") {
      await decideAllocation({
        allocationId: a.id,
        action: "CONFIRM",
        closeRemainingShortage: a.statementLine.vendorNameRaw === "청주씨엠씨",
        decidedBy: "E2E_VERIFIER",
      });
    }
  }

  const period = await createOrGetClosingPeriod("2026-11");
  const closingCrossCheck = await comparePeriodWithAllocations(period.id);
  console.log(
    `4) Closing <- Allocation readonly cross-check: vendors=${closingCrossCheck.vendorCount}, allMatched=${closingCrossCheck.allMatched}, grandTotal=${closingCrossCheck.grandTotal.toLocaleString()} KRW`
  );
  if (
    !closingCrossCheck.allMatched ||
    closingCrossCheck.vendorCount !== 10 ||
    closingCrossCheck.grandTotal !== 138_955_482n
  ) {
    throw new Error(
      `Closing cross-check mismatch: ${JSON.stringify(
        closingCrossCheck,
        (_, v) => (typeof v === "bigint" ? v.toString() : v)
      )}`
    );
  }

  // 5) Verify Excel Write-Back onto the real cumulative PO Excel!
  const writeback = await exportWritebackPoExcel({
    buffer: excelBuf,
    yearMonth: "2026-11",
  });
  const wbCheck = new ExcelJS.Workbook();
  await wbCheck.xlsx.load(
    writeback.buffer.buffer.slice(
      writeback.buffer.byteOffset,
      writeback.buffer.byteOffset + writeback.buffer.byteLength
    ) as ArrayBuffer
  );
  const reviewWs = wbCheck.getWorksheet("배분검토_2026-11");
  if (!reviewWs || writeback.stampedRowCount === 0) {
    throw new Error("Excel write-back failed to stamp rows or add review worksheet");
  }
  console.log(
    `5) Excel Write-Back PASS: stampedRows=${writeback.stampedRowCount}, reviewRows=${writeback.reviewRowCount}`
  );

  // Re-run executeMonthlyAllocation("2026-11") once so UI shows realistic AUTO + PROPOSED review queue!
  const uiReady = await executeMonthlyAllocation("2026-11");
  console.log(
    `6) UI review queue ready for 2026-11: AUTO=${uiReady.autoCount}, PROPOSED=${uiReady.proposedCount}`
  );
  console.log("ALL ADR-001 POSTGRESQL E2E CHECKS PASSED!");
}

main()
  .catch((err) => {
    console.error("[verify-adr001-db] FAILED:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
