import { prisma } from "../src/lib/prisma";

/**
 * 마스터 데이터(BOM · 품목 · 제조소 · 협력업체/연락처 · 공급규칙 · 회사정보)는 100% 보존하고
 * 매입마감 · 발주 · 생산 · MRP · 물류(창고이동/출하/월말재고대조) · WP-07 · WP-08A · WP-09(1·2차)
 * 전체 거래 데이터를 깨끗하게 초기화한다.
 */
async function main() {
  console.log("[reset] Clearing all transactional / mock / test data (preserving master data)...");

  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      -- WP-09 2차 (식약처 보고 · 실제 회수 · 품질사건 이력)
      "MfdsSubmissionRecord",
      "MfdsReportSnapshot",
      "MfdsReportReview",
      "ActualRecallScopeChange",
      "ActualRecallReceipt",
      "ActualRecallEvent",
      "ActualRecallCustomer",
      "ActualRecallCase",
      "QualityIncidentEvent",
      -- WP-09 1차 (모의회수)
      "RecallTargetLine",
      "RecallRun",
      -- WP-07 (ECOUNT 판매전표 대사)
      "EcountSalesReconLine",
      "EcountSalesReconBatch",
      -- WP-08A (시장출하 · LOT · 출하보고)
      "ShipmentExportLine",
      "ShipmentExportLog",
      "ShipmentBatchSplitLog",
      "UnreleasedShipmentIncident",
      "ShipmentLine",
      "ShipmentReportBatch",
      "ReleaseNotice",
      "ReleaseDecision",
      "LotEvidence",
      "Lot",
      -- 직납·직출하 물류 · 품질수신 · 재고 스냅숏
      "QualityInspectionRecord",
      "MonthlyStockReconLine",
      "MonthlyStockReconBatch",
      "WarehouseTransfer",
      "MonthlyStockReturn",
      "StockSnapshotRow",
      "StockSnapshotImport",
      "MonthlyReviewItem",
      "MonthlyReview",
      -- M7 생산발주 · MRP · 사급 차감
      "CustomerOrderLine",
      "CustomerOrder",
      "SuggestionAdoption",
      "MrpRunLine",
      "MrpRun",
      "ReconciliationIssue",
      "ConsumptionPosting",
      "EcountExportBatch",
      "ProductionCompletion",
      "RequirementLine",
      "RequirementSnapshot",
      "ProductionOrderLine",
      "ProductionOrder",
      -- 매입마감 · 부자재 발주 · 거래명세서
      "Allocation",
      "StatementLine",
      "VendorStatement",
      "EcountUploadBatch",
      "ClosingConfirmationLine",
      "ClosingConfirmation",
      "Receipt",
      "PurchaseOrderLine",
      "PurchaseOrder",
      "PurchaseExclusionLog",
      "ReconciliationException",
      "ReconciliationResult",
      "HometaxInvoice",
      "EcountPurchaseLine",
      "InternalPurchaseLine",
      "ClosingPeriod"
    RESTART IDENTITY CASCADE
  `);

  await prisma.stockSnapshotImport.create({
    data: {
      fileSha256: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT",
      asOf: new Date(),
      importedBy: "master-demo",
    },
  });

  // Remove any placeholder auto-created test vendors (999-xx-xxxxx)
  await prisma.vendor.deleteMany({
    where: { businessRegNoDigits: { startsWith: "999" } },
  });

  const summary = {
    preservedMasters: {
      manufacturers: await prisma.manufacturer.count(),
      vendors: await prisma.vendor.count(),
      items: await prisma.item.count(),
      bomVersions: await prisma.bomVersion.count(),
      supplyRuleSets: await prisma.supplyRuleSet.count(),
    },
    clearedTransactions: {
      closingPeriods: await prisma.closingPeriod.count(),
      customerOrders: await prisma.customerOrder.count(),
      productionOrders: await prisma.productionOrder.count(),
      purchaseOrders: await prisma.purchaseOrder.count(),
      warehouseTransfers: await prisma.warehouseTransfer.count(),
      shipmentBatches: await prisma.shipmentReportBatch.count(),
      salesReconBatches: await prisma.ecountSalesReconBatch.count(),
      monthlyStockRecons: await prisma.monthlyStockReconBatch.count(),
      lots: await prisma.lot.count(),
      incidents: await prisma.unreleasedShipmentIncident.count(),
      mockRecalls: await prisma.recallRun.count(),
      actualRecalls: await prisma.actualRecallCase.count(),
      mfdsSnapshots: await prisma.mfdsReportSnapshot.count(),
    },
  };
  console.log("[reset] Done:", JSON.stringify(summary, null, 2));
}

main()
  .catch((err) => {
    console.error("[reset] FAILED:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
