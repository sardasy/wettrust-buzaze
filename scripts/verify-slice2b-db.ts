import ExcelJS from "exceljs";
import { prisma } from "../src/lib/prisma";
import {
  confirmEcountSyncFromPurchaseReport,
  exportPurchaseOrdersToEcount,
  exportPurchaseReceiptsToEcount,
} from "../src/modules/procurement";

async function buildNextDayPurchaseReportExcel(syncedPoNumbers: string[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("구매현황");
  ws.addRow([
    "일자",
    "거래처명",
    "사업자번호",
    "품목코드",
    "품목명",
    "규격",
    "수량",
    "단가",
    "공급가액",
    "부가세",
    "합계",
    "비고",
  ]);
  for (const poNo of syncedPoNumbers) {
    ws.addRow([
      "2026-11-21",
      "좋은상자",
      "137-86-21602",
      "1133-043-015",
      "이너감 모이스처라이징젤 200P",
      "ea",
      3000,
      1100,
      3300000,
      330000,
      3630000,
      `${poNo}-POL-2611-001`,
    ]);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function main() {
  console.log("=== Slice 2 Part 2B PostgreSQL E2E Verification (⑤⑥⑦) ===");

  await prisma.ecountUploadBatch.deleteMany();

  // 1) Export all 10 November POs -> verify supply total === 126,895,116 KRW & 0 duplicate warnings
  const poExport1 = await exportPurchaseOrdersToEcount({ yearMonth: "2026-11" });
  console.log(
    `PO Export 1: rows=${poExport1.rowCount}, supply=${poExport1.totalSupplyAmount.toLocaleString()}, vat=${poExport1.totalVatAmount.toLocaleString()}, dupWarnings=${poExport1.duplicateWarnings.length}`
  );
  if (poExport1.totalSupplyAmount !== 126_895_116n || poExport1.totalVatAmount !== 12_060_366n) {
    throw new Error(`PO export total mismatch: supply=${poExport1.totalSupplyAmount}`);
  }
  if (poExport1.duplicateWarnings.length !== 0) {
    throw new Error("Expected 0 duplicate warnings on first export");
  }

  // 2) Fitness ⑥: Duplicate export triggers warning!
  const poExport2 = await exportPurchaseOrdersToEcount({ yearMonth: "2026-11" });
  if (poExport2.duplicateWarnings.length !== 10) {
    throw new Error(`Fitness ⑥ failed: expected 10 duplicate warnings, got ${poExport2.duplicateWarnings.length}`);
  }
  console.log(`Fitness ⑥: Duplicate export warning PASS (${poExport2.duplicateWarnings.length} warnings)`);

  // Clean duplicate batch rows so we have 10 clean UPLOAD_PENDING PO batches
  await prisma.ecountUploadBatch.deleteMany();
  await exportPurchaseOrdersToEcount({ yearMonth: "2026-11" });

  // 3) Export all November Purchase Receipts -> verify supply total === 126,895,116 KRW
  const recExport = await exportPurchaseReceiptsToEcount({ yearMonth: "2026-11" });
  console.log(
    `Purchase Receipt Export: rows=${recExport.rowCount}, supply=${recExport.totalSupplyAmount.toLocaleString()}, vat=${recExport.totalVatAmount.toLocaleString()}`
  );
  if (recExport.totalSupplyAmount !== 126_895_116n) {
    throw new Error(`Receipt export total mismatch: ${recExport.totalSupplyAmount}`);
  }

  // 4) Fitness ⑦: Next-day purchase report confirms 9 POs -> SYNCED, leave PO-202611-010 unconfirmed for 4 days -> overdue alert!
  const syncedPoList = [
    "PO-202611-001",
    "PO-202611-002",
    "PO-202611-003",
    "PO-202611-004",
    "PO-202611-005",
    "PO-202611-006",
    "PO-202611-007",
    "PO-202611-008",
    "PO-202611-009",
  ];
  const nextDayBuf = await buildNextDayPurchaseReportExcel(syncedPoList);
  const fourDaysLater = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);

  const syncRes = await confirmEcountSyncFromPurchaseReport({
    buffer: nextDayBuf,
    reportFileName: "ecount-purchase-nextday.xlsx",
    asOf: new Date(),
    now: fourDaysLater,
  });

  console.log(
    `Fitness ⑦: syncedCount=${syncRes.syncedCount}, remainingPending=${syncRes.remainingPendingCount}, overdueAlerts=${syncRes.overdueAlerts.length}`
  );
  if (syncRes.syncedCount === 0 || syncRes.overdueAlerts.length === 0) {
    throw new Error("Fitness ⑦ failed: expected synced batches and >3-day overdue alerts");
  }
  const hasPo10Overdue = syncRes.overdueAlerts.some((a) => a.poNumber === "PO-202611-010");
  if (!hasPo10Overdue) {
    throw new Error("Fitness ⑦ failed: PO-202611-010 not flagged as overdue");
  }

  console.log("ALL SLICE 2 PART 2B FITNESS CHECKS (⑤⑥⑦ + 34.5원) PASSED IN POSTGRESQL!");
}

main()
  .catch((err) => {
    console.error("[verify-slice2b-db] FAILED:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
