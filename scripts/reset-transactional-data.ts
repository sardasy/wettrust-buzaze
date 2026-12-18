import { prisma } from "../src/lib/prisma";

async function main() {
  console.log("[reset] Clearing all transactional / mock / test data...");

  await prisma.allocation.deleteMany();
  await prisma.statementLine.deleteMany();
  await prisma.vendorStatement.deleteMany();
  await prisma.ecountUploadBatch.deleteMany();
  await prisma.closingConfirmationLine.deleteMany();
  await prisma.closingConfirmation.deleteMany();
  await prisma.receipt.deleteMany();
  await prisma.purchaseOrderLine.deleteMany();
  await prisma.purchaseOrder.deleteMany();

  await prisma.purchaseExclusionLog.deleteMany();
  await prisma.reconciliationException.deleteMany();
  await prisma.reconciliationResult.deleteMany();
  await prisma.hometaxInvoice.deleteMany();
  await prisma.ecountPurchaseLine.deleteMany();
  await prisma.internalPurchaseLine.deleteMany();
  await prisma.closingPeriod.deleteMany();

  // Clear M7 transactional / test data
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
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
      "ProductionOrder"
    RESTART IDENTITY CASCADE
  `);

  const stockCount = await prisma.stockSnapshotImport.count();
  if (stockCount === 0) {
    await prisma.stockSnapshotImport.create({
      data: {
        fileSha256: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT",
        asOf: new Date(),
        importedBy: "scm-staff",
      },
    });
  }

  // Remove any placeholder auto-created test vendors (999-xx-xxxxx)
  await prisma.vendor.deleteMany({
    where: { businessRegNoDigits: { startsWith: "999" } },
  });

  const counts = {
    purchaseOrders: await prisma.purchaseOrder.count(),
    receipts: await prisma.receipt.count(),
    confirmations: await prisma.closingConfirmation.count(),
    statements: await prisma.vendorStatement.count(),
    allocations: await prisma.allocation.count(),
    internalLines: await prisma.internalPurchaseLine.count(),
    ecountLines: await prisma.ecountPurchaseLine.count(),
    hometaxInvoices: await prisma.hometaxInvoice.count(),
    reconciliations: await prisma.reconciliationResult.count(),
    ecountBatches: await prisma.ecountUploadBatch.count(),
  };
  console.log("[reset] Transactional counts after clear:", counts);
}

main()
  .catch((err) => {
    console.error("[reset] FAILED:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
