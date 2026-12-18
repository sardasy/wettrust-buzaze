-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "ItemKind" AS ENUM ('FINISHED', 'MATERIAL', 'GOODS');

-- CreateEnum
CREATE TYPE "UploadStatus" AS ENUM ('VALIDATED', 'PARTIAL', 'REJECTED');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('ERROR', 'WARNING', 'INFO');

-- CreateEnum
CREATE TYPE "PackagingStage" AS ENUM ('CONTENT', 'PRIMARY', 'POUCH', 'UNIT_BOX', 'INNER_BOX', 'OUTER_BOX', 'SHIPPING_UNIT');

-- CreateEnum
CREATE TYPE "BomVersionStatus" AS ENUM ('DRAFT', 'APPROVED', 'EFFECTIVE', 'SUPERSEDED', 'REJECTED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "Decision" AS ENUM ('APPROVED', 'REJECTED', 'CANCELLED', 'BLOCKED_SELF', 'APPLIED', 'VENDOR_SELECTED');

-- CreateEnum
CREATE TYPE "ProcurementType" AS ENUM ('WT_CONSIGNED', 'MANUFACTURER_TURNKEY', 'CUSTOMER_CONSIGNED');

-- CreateEnum
CREATE TYPE "ManufacturerKind" AS ENUM ('CONTRACT', 'OWN_PLANT');

-- CreateEnum
CREATE TYPE "RuleSetStatus" AS ENUM ('DRAFT', 'APPROVED', 'EFFECTIVE', 'SUPERSEDED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ProdLineStatus" AS ENUM ('DRAFT', 'CONFIRMED', 'IN_PRODUCTION', 'COMPLETED', 'CLOSED_SHORT', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SnapshotStatus" AS ENUM ('ACTIVE', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "ContainerRule" AS ENUM ('PROPORTIONAL', 'PER_OUTER_BOX', 'PER_INNER_BOX');

-- CreateEnum
CREATE TYPE "PostingStatus" AS ENUM ('PENDING_EXPORT', 'EXPORTED', 'CONFIRMED_IN_ECOUNT');

-- CreateEnum
CREATE TYPE "IssueKind" AS ENUM ('NEGATIVE_PROJECTED', 'ECOUNT_MISMATCH', 'MONTHLY_RETURN_DIFF', 'UNCONVERTED_UNIT');

-- CreateEnum
CREATE TYPE "IssueStatus" AS ENUM ('OPEN', 'RESOLVED', 'WAIVED');

-- CreateTable
CREATE TABLE "Item" (
    "id" TEXT NOT NULL,
    "ecountCode" TEXT NOT NULL,
    "kind" "ItemKind" NOT NULL,
    "category" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "spec" TEXT,
    "size" TEXT,
    "stockUnit" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "inventoryTracked" BOOLEAN NOT NULL DEFAULT true,
    "importId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnitConversion" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "bomUnit" TEXT NOT NULL,
    "factor" DECIMAL(18,6) NOT NULL,
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),

    CONSTRAINT "UnitConversion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ItemMasterImport" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "importedBy" TEXT NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ItemMasterImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BomUploadBatch" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "fileBlobKey" TEXT NOT NULL,
    "templateVersion" TEXT NOT NULL,
    "status" "UploadStatus" NOT NULL,
    "header" JSONB NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BomUploadBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BomStagingRow" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "sheet" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "raw" JSONB NOT NULL,
    "fgCode" TEXT,
    "fgName" TEXT,
    "lineNo" TEXT,
    "stage" "PackagingStage",
    "materialCode" TEXT,
    "qty" DECIMAL(18,6),
    "unit" TEXT,

    CONSTRAINT "BomStagingRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BomValidationIssue" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "rowNumber" INTEGER,
    "fgKey" TEXT,
    "ruleCode" TEXT NOT NULL,
    "severity" "Severity" NOT NULL,
    "message" TEXT NOT NULL,

    CONSTRAINT "BomValidationIssue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BomVersion" (
    "id" TEXT NOT NULL,
    "finishedItemId" TEXT NOT NULL,
    "versionNo" INTEGER NOT NULL,
    "status" "BomVersionStatus" NOT NULL,
    "baseQty" INTEGER NOT NULL,
    "effectiveFrom" DATE,
    "contentHash" TEXT NOT NULL,
    "sourceDoc" TEXT NOT NULL,
    "changeNote" TEXT,
    "batchId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "effectiveAt" TIMESTAMP(3),
    "supersededAt" TIMESTAMP(3),

    CONSTRAINT "BomVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BomLine" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "lineNo" TEXT NOT NULL,
    "stage" "PackagingStage" NOT NULL,
    "materialItemId" TEXT NOT NULL,
    "qtyPerBase" DECIMAL(18,6) NOT NULL,
    "unit" TEXT NOT NULL,
    "lossRatePct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "note" TEXT,
    "sourceRef" TEXT,

    CONSTRAINT "BomLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BomSubComponent" (
    "id" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "spec" TEXT,
    "qty" DECIMAL(18,6),
    "unit" TEXT,

    CONSTRAINT "BomSubComponent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApproverAssignment" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "approverId" TEXT NOT NULL,
    "deputyId" TEXT,
    "reviewerId" TEXT,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),

    CONSTRAINT "ApproverAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalRecord" (
    "id" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "decidedBy" TEXT NOT NULL,
    "decision" "Decision" NOT NULL,
    "asDeputy" BOOLEAN NOT NULL DEFAULT false,
    "comment" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApprovalRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonthlyReview" (
    "id" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "reviewedAt" TIMESTAMP(3) NOT NULL,
    "note" TEXT,

    CONSTRAINT "MonthlyReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonthlyReviewItem" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "approvalRecordId" TEXT NOT NULL,
    "flag" TEXT NOT NULL,
    "comment" TEXT,

    CONSTRAINT "MonthlyReviewItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Manufacturer" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ManufacturerKind" NOT NULL,
    "ecountWarehouseCode" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Manufacturer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplyRuleSet" (
    "id" TEXT NOT NULL,
    "manufacturerId" TEXT NOT NULL,
    "versionNo" INTEGER NOT NULL,
    "status" "RuleSetStatus" NOT NULL DEFAULT 'DRAFT',
    "effectiveFrom" DATE,
    "effectiveAt" TIMESTAMP(3),
    "supersededAt" TIMESTAMP(3),
    "defaultType" "ProcurementType",
    "sourceDoc" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplyRuleSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplyRule" (
    "id" TEXT NOT NULL,
    "ruleSetId" TEXT NOT NULL,
    "finishedItemId" TEXT,
    "materialItemId" TEXT,
    "stage" "PackagingStage",
    "procurementType" "ProcurementType" NOT NULL,
    "leadTimeDays" INTEGER NOT NULL DEFAULT 14,
    "minOrderQty" DECIMAL(18,6),
    "orderMultiple" DECIMAL(18,6) NOT NULL DEFAULT 1,
    "note" TEXT,

    CONSTRAINT "SupplyRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductionOrder" (
    "id" TEXT NOT NULL,
    "orderNo" TEXT NOT NULL,
    "manufacturerId" TEXT NOT NULL,
    "orderedOn" DATE NOT NULL,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "ProductionOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductionOrderLine" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "finishedItemId" TEXT NOT NULL,
    "orderQty" INTEGER NOT NULL,
    "dueDate" DATE NOT NULL,
    "status" "ProdLineStatus" NOT NULL DEFAULT 'DRAFT',
    "confirmedAt" TIMESTAMP(3),
    "confirmedBy" TEXT,
    "completedQty" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProductionOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductionCompletion" (
    "id" TEXT NOT NULL,
    "poLineId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "qty" INTEGER NOT NULL,
    "cumulativeQty" INTEGER NOT NULL,
    "completedOn" DATE NOT NULL,
    "lotNo" TEXT,
    "sourceKey" TEXT NOT NULL,
    "reversalOfId" TEXT,
    "enteredBy" TEXT NOT NULL,
    "enteredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductionCompletion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RequirementSnapshot" (
    "id" TEXT NOT NULL,
    "poLineId" TEXT NOT NULL,
    "bomVersionId" TEXT NOT NULL,
    "supplyRuleSetId" TEXT NOT NULL,
    "orderQty" INTEGER NOT NULL,
    "baseQty" INTEGER NOT NULL,
    "calcVersion" TEXT NOT NULL DEFAULT 'MRP-1',
    "status" "SnapshotStatus" NOT NULL DEFAULT 'ACTIVE',
    "fixedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fixedBy" TEXT NOT NULL,
    "reason" TEXT,
    "warnings" JSONB,

    CONSTRAINT "RequirementSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RequirementLine" (
    "id" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "bomLineNo" TEXT NOT NULL,
    "materialItemId" TEXT NOT NULL,
    "stage" "PackagingStage" NOT NULL,
    "procurementType" "ProcurementType" NOT NULL,
    "bomUnit" TEXT NOT NULL,
    "qtyPerBase" DECIMAL(18,6) NOT NULL,
    "lossRatePct" DECIMAL(5,2) NOT NULL,
    "containerRule" "ContainerRule" NOT NULL,
    "innerPerCarton" INTEGER,
    "stockUnit" TEXT NOT NULL,
    "conversionFactor" DECIMAL(18,6) NOT NULL,
    "grossStockQty" DECIMAL(18,3) NOT NULL,
    "tracked" BOOLEAN NOT NULL,

    CONSTRAINT "RequirementLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MrpRun" (
    "id" TEXT NOT NULL,
    "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "asOfStockId" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "resultHash" TEXT NOT NULL,
    "draftReference" JSONB NOT NULL,
    "info" JSONB NOT NULL,
    "runBy" TEXT NOT NULL,

    CONSTRAINT "MrpRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MrpRunLine" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "materialItemId" TEXT NOT NULL,
    "manufacturerId" TEXT NOT NULL,
    "grossOpen" DECIMAL(18,3) NOT NULL,
    "projectedStock" DECIMAL(18,3) NOT NULL,
    "openPurchase" DECIMAL(18,3) NOT NULL,
    "netRequirement" DECIMAL(18,3) NOT NULL,
    "suggestedQty" DECIMAL(18,3) NOT NULL,
    "needDate" DATE,
    "orderByDate" DATE,
    "urgent" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "MrpRunLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SuggestionAdoption" (
    "id" TEXT NOT NULL,
    "mrpRunLineId" TEXT NOT NULL,
    "purchaseOrderLineId" TEXT NOT NULL,
    "adoptedBy" TEXT NOT NULL,
    "adoptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SuggestionAdoption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsumptionPosting" (
    "id" TEXT NOT NULL,
    "completionId" TEXT NOT NULL,
    "requirementLineId" TEXT NOT NULL,
    "materialItemId" TEXT NOT NULL,
    "manufacturerId" TEXT NOT NULL,
    "warehouseCode" TEXT NOT NULL,
    "qtyStockUnit" DECIMAL(18,3) NOT NULL,
    "unit" TEXT NOT NULL,
    "postedOn" DATE NOT NULL,
    "status" "PostingStatus" NOT NULL DEFAULT 'PENDING_EXPORT',
    "exportBatchId" TEXT,

    CONSTRAINT "ConsumptionPosting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcountExportBatch" (
    "id" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "blobKey" TEXT NOT NULL,
    "fileBytes" BYTEA,
    "rowCount" INTEGER NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uploadedConfirmedAt" TIMESTAMP(3),
    "uploadedConfirmedBy" TEXT,

    CONSTRAINT "EcountExportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockSnapshotImport" (
    "id" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "asOf" TIMESTAMP(3) NOT NULL,
    "importedBy" TEXT NOT NULL,

    CONSTRAINT "StockSnapshotImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockSnapshotRow" (
    "id" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "warehouseCode" TEXT NOT NULL,
    "itemCode" TEXT NOT NULL,
    "qty" DECIMAL(18,3) NOT NULL,

    CONSTRAINT "StockSnapshotRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReconciliationIssue" (
    "id" TEXT NOT NULL,
    "kind" "IssueKind" NOT NULL,
    "materialItemId" TEXT NOT NULL,
    "manufacturerId" TEXT NOT NULL,
    "warehouseCode" TEXT NOT NULL,
    "expectedQty" DECIMAL(18,3),
    "actualQty" DECIMAL(18,3),
    "diffQty" DECIMAL(18,3),
    "refType" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "status" "IssueStatus" NOT NULL DEFAULT 'OPEN',
    "resolution" TEXT,
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReconciliationIssue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonthlyStockReturn" (
    "id" TEXT NOT NULL,
    "manufacturerId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "receivedOn" DATE NOT NULL,
    "rows" JSONB NOT NULL,

    CONSTRAINT "MonthlyStockReturn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Item_ecountCode_key" ON "Item"("ecountCode");

-- CreateIndex
CREATE UNIQUE INDEX "UnitConversion_itemId_bomUnit_key" ON "UnitConversion"("itemId", "bomUnit");

-- CreateIndex
CREATE UNIQUE INDEX "ItemMasterImport_fileSha256_key" ON "ItemMasterImport"("fileSha256");

-- CreateIndex
CREATE UNIQUE INDEX "BomUploadBatch_fileSha256_key" ON "BomUploadBatch"("fileSha256");

-- CreateIndex
CREATE UNIQUE INDEX "BomStagingRow_batchId_sheet_rowNumber_key" ON "BomStagingRow"("batchId", "sheet", "rowNumber");

-- CreateIndex
CREATE INDEX "BomValidationIssue_batchId_fgKey_idx" ON "BomValidationIssue"("batchId", "fgKey");

-- CreateIndex
CREATE UNIQUE INDEX "BomVersion_finishedItemId_versionNo_key" ON "BomVersion"("finishedItemId", "versionNo");

-- CreateIndex
CREATE UNIQUE INDEX "BomLine_versionId_materialItemId_key" ON "BomLine"("versionId", "materialItemId");

-- CreateIndex
CREATE UNIQUE INDEX "BomLine_versionId_lineNo_key" ON "BomLine"("versionId", "lineNo");

-- CreateIndex
CREATE INDEX "ApprovalRecord_decidedAt_idx" ON "ApprovalRecord"("decidedAt");

-- CreateIndex
CREATE UNIQUE INDEX "MonthlyReview_period_key" ON "MonthlyReview"("period");

-- CreateIndex
CREATE UNIQUE INDEX "MonthlyReviewItem_approvalRecordId_key" ON "MonthlyReviewItem"("approvalRecordId");

-- CreateIndex
CREATE UNIQUE INDEX "Manufacturer_code_key" ON "Manufacturer"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Manufacturer_ecountWarehouseCode_key" ON "Manufacturer"("ecountWarehouseCode");

-- CreateIndex
CREATE UNIQUE INDEX "SupplyRuleSet_manufacturerId_versionNo_key" ON "SupplyRuleSet"("manufacturerId", "versionNo");

-- CreateIndex
CREATE UNIQUE INDEX "SupplyRule_ruleSetId_finishedItemId_materialItemId_stage_key" ON "SupplyRule"("ruleSetId", "finishedItemId", "materialItemId", "stage");

-- CreateIndex
CREATE UNIQUE INDEX "ProductionOrder_orderNo_key" ON "ProductionOrder"("orderNo");

-- CreateIndex
CREATE UNIQUE INDEX "ProductionOrderLine_orderId_lineNo_key" ON "ProductionOrderLine"("orderId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "ProductionCompletion_sourceKey_key" ON "ProductionCompletion"("sourceKey");

-- CreateIndex
CREATE UNIQUE INDEX "ProductionCompletion_reversalOfId_key" ON "ProductionCompletion"("reversalOfId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductionCompletion_poLineId_seq_key" ON "ProductionCompletion"("poLineId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "RequirementLine_snapshotId_materialItemId_key" ON "RequirementLine"("snapshotId", "materialItemId");

-- CreateIndex
CREATE UNIQUE INDEX "MrpRunLine_runId_materialItemId_manufacturerId_key" ON "MrpRunLine"("runId", "materialItemId", "manufacturerId");

-- CreateIndex
CREATE UNIQUE INDEX "SuggestionAdoption_mrpRunLineId_key" ON "SuggestionAdoption"("mrpRunLineId");

CREATE UNIQUE INDEX "SuggestionAdoption_purchaseOrderLineId_key" ON "SuggestionAdoption"("purchaseOrderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "ConsumptionPosting_completionId_requirementLineId_key" ON "ConsumptionPosting"("completionId", "requirementLineId");

-- CreateIndex
CREATE UNIQUE INDEX "EcountExportBatch_fileSha256_key" ON "EcountExportBatch"("fileSha256");

-- CreateIndex
CREATE UNIQUE INDEX "StockSnapshotImport_fileSha256_key" ON "StockSnapshotImport"("fileSha256");

-- CreateIndex
CREATE UNIQUE INDEX "StockSnapshotRow_importId_warehouseCode_itemCode_key" ON "StockSnapshotRow"("importId", "warehouseCode", "itemCode");

-- CreateIndex
CREATE UNIQUE INDEX "MonthlyStockReturn_manufacturerId_period_key" ON "MonthlyStockReturn"("manufacturerId", "period");

-- AddForeignKey
ALTER TABLE "Item" ADD CONSTRAINT "Item_importId_fkey" FOREIGN KEY ("importId") REFERENCES "ItemMasterImport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnitConversion" ADD CONSTRAINT "UnitConversion_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BomStagingRow" ADD CONSTRAINT "BomStagingRow_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "BomUploadBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BomValidationIssue" ADD CONSTRAINT "BomValidationIssue_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "BomUploadBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BomVersion" ADD CONSTRAINT "BomVersion_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "BomUploadBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BomLine" ADD CONSTRAINT "BomLine_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "BomVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BomSubComponent" ADD CONSTRAINT "BomSubComponent_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "BomLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonthlyReviewItem" ADD CONSTRAINT "MonthlyReviewItem_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "MonthlyReview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplyRuleSet" ADD CONSTRAINT "SupplyRuleSet_manufacturerId_fkey" FOREIGN KEY ("manufacturerId") REFERENCES "Manufacturer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplyRule" ADD CONSTRAINT "SupplyRule_ruleSetId_fkey" FOREIGN KEY ("ruleSetId") REFERENCES "SupplyRuleSet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionOrder" ADD CONSTRAINT "ProductionOrder_manufacturerId_fkey" FOREIGN KEY ("manufacturerId") REFERENCES "Manufacturer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionOrderLine" ADD CONSTRAINT "ProductionOrderLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "ProductionOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductionCompletion" ADD CONSTRAINT "ProductionCompletion_poLineId_fkey" FOREIGN KEY ("poLineId") REFERENCES "ProductionOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequirementSnapshot" ADD CONSTRAINT "RequirementSnapshot_poLineId_fkey" FOREIGN KEY ("poLineId") REFERENCES "ProductionOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequirementLine" ADD CONSTRAINT "RequirementLine_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "RequirementSnapshot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MrpRunLine" ADD CONSTRAINT "MrpRunLine_runId_fkey" FOREIGN KEY ("runId") REFERENCES "MrpRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsumptionPosting" ADD CONSTRAINT "ConsumptionPosting_completionId_fkey" FOREIGN KEY ("completionId") REFERENCES "ProductionCompletion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsumptionPosting" ADD CONSTRAINT "ConsumptionPosting_requirementLineId_fkey" FOREIGN KEY ("requirementLineId") REFERENCES "RequirementLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsumptionPosting" ADD CONSTRAINT "ConsumptionPosting_exportBatchId_fkey" FOREIGN KEY ("exportBatchId") REFERENCES "EcountExportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockSnapshotRow" ADD CONSTRAINT "StockSnapshotRow_importId_fkey" FOREIGN KEY ("importId") REFERENCES "StockSnapshotImport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
