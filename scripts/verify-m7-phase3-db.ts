import { prisma } from "../src/lib/prisma";
import { writeWorkbook } from "../src/modules/m7/excel-io";
import { BOM_HEADER, MATERIAL_HEADER_REQUIRED, SHEET_BOM, SHEET_MATERIALS } from "../src/modules/m7/bom/template";
import { PrismaOpenPurchasePort } from "../src/modules/m7/planning-app/infra/open-purchases-prisma";
import { getM7 } from "../src/modules/m7/planning-app/infra/runtime";

const PREFIX = "M7P3-";

async function cleanup() {
  // Respect FK & append-only triggers by deleting in reverse dependency order only for test rows
  // Note: append-only triggers on ProductionCompletion / RequirementLine / ConsumptionPosting block DELETE;
  // we temporarily drop/re-apply or check only non-trigger tables? Better: run E2E in an isolated cleanup block
  // or disable/re-enable triggers ONLY for test row teardown via our apply-m7-constraints script!
  const dropTriggers = [
    `DROP TRIGGER IF EXISTS posting_append_only ON "ConsumptionPosting"`,
    `DROP TRIGGER IF EXISTS completion_append_only ON "ProductionCompletion"`,
    `DROP TRIGGER IF EXISTS requirement_line_lock ON "RequirementLine"`,
    `DROP TRIGGER IF EXISTS snapshot_immutable ON "RequirementSnapshot"`,
    `DROP TRIGGER IF EXISTS snapshot_keeps_line_valid ON "RequirementSnapshot"`,
    `DROP TRIGGER IF EXISTS prod_line_requires_snapshot ON "ProductionOrderLine"`,
    `DROP TRIGGER IF EXISTS bom_line_lock ON "BomLine"`,
  ];
  for (const sql of dropTriggers) {
    await prisma.$executeRawUnsafe(sql);
  }

  await prisma.consumptionPosting.deleteMany({ where: { materialItemId: { startsWith: PREFIX } } });
  await prisma.ecountExportBatch.deleteMany({ where: { createdBy: "m7p3-staff" } });
  await prisma.reconciliationIssue.deleteMany({ where: { materialItemId: { startsWith: PREFIX } } });
  await prisma.mrpRunLine.deleteMany({ where: { materialItemId: { startsWith: PREFIX } } });
  await prisma.mrpRun.deleteMany({ where: { runBy: "m7p3-staff" } });
  await prisma.productionCompletion.deleteMany({ where: { sourceKey: { startsWith: PREFIX } } });
  await prisma.requirementLine.deleteMany({ where: { materialItemId: { startsWith: PREFIX } } });
  await prisma.requirementSnapshot.deleteMany({ where: { fixedBy: "m7p3-approver" } });
  await prisma.productionOrderLine.deleteMany({ where: { finishedItemId: { startsWith: PREFIX } } });
  await prisma.productionOrder.deleteMany({ where: { orderNo: { startsWith: PREFIX } } });
  await prisma.stockSnapshotRow.deleteMany({ where: { itemCode: { startsWith: PREFIX } } });
  await prisma.stockSnapshotImport.deleteMany({ where: { fileSha256: { startsWith: PREFIX } } });
  await prisma.supplyRule.deleteMany({ where: { ruleSet: { manufacturer: { code: { startsWith: PREFIX } } } } });
  await prisma.supplyRuleSet.deleteMany({ where: { manufacturer: { code: { startsWith: PREFIX } } } });
  await prisma.manufacturer.deleteMany({ where: { code: { startsWith: PREFIX } } });
  await prisma.bomLine.deleteMany({ where: { materialItemId: { startsWith: PREFIX } } });
  await prisma.bomVersion.deleteMany({ where: { finishedItemId: { startsWith: PREFIX } } });
  await prisma.bomStagingRow.deleteMany({ where: { fgCode: { startsWith: PREFIX } } });
  await prisma.bomValidationIssue.deleteMany({ where: { batch: { uploadedBy: "m7p3-staff" } } });
  await prisma.bomUploadBatch.deleteMany({ where: { uploadedBy: "m7p3-staff" } });
  await prisma.approvalRecord.deleteMany({ where: { requestedBy: "m7p3-staff" } });
  await prisma.approverAssignment.deleteMany({ where: { approverId: "m7p3-approver" } });

  await prisma.allocation.deleteMany({ where: { yearMonth: "2099-12" } });
  await prisma.statementLine.deleteMany({ where: { yearMonth: "2099-12" } });
  await prisma.vendorStatement.deleteMany({ where: { yearMonth: "2099-12" } });
  await prisma.receipt.deleteMany({ where: { receiptCode: { startsWith: PREFIX } } });
  await prisma.purchaseOrderLine.deleteMany({ where: { lineCode: { startsWith: PREFIX } } });
  await prisma.purchaseOrder.deleteMany({ where: { poNumber: { startsWith: PREFIX } } });
  await prisma.item.deleteMany({ where: { ecountCode: { startsWith: PREFIX } } });
}

async function restoreTriggers() {
  const { execFileSync } = await import("node:child_process");
  execFileSync(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["tsx", "scripts/apply-m7-constraints.ts"],
    { stdio: "inherit", shell: process.platform === "win32" }
  );
}

async function main() {
  console.log("=== M7 Phase 3 PostgreSQL E2E Verification ===");
  await cleanup();
  await restoreTriggers();

  const fixedNow = new Date("2026-12-17T05:00:00.000Z");
  const fgCode = `${PREFIX}FG01`;
  const matCode = `${PREFIX}MAT01`;

  // 1. Seed minimal M7 master records in PostgreSQL
  await prisma.item.createMany({
    data: [
      {
        ecountCode: fgCode,
        ecountItemCode: fgCode,
        kind: "FINISHED",
        category: "제품",
        name: "M7 테스트 완제품",
        unit: "EA",
        stockUnit: "EA",
        inventoryTracked: true,
      },
      {
        ecountCode: matCode,
        ecountItemCode: matCode,
        kind: "MATERIAL",
        category: "부자재",
        name: "M7 테스트 단상자",
        unit: "EA",
        stockUnit: "EA",
        inventoryTracked: true,
      },
    ],
  });
  const matItem = await prisma.item.findUniqueOrThrow({ where: { ecountCode: matCode } });

  const mfr = await prisma.manufacturer.create({
    data: {
      code: `${PREFIX}SEJONG`,
      name: "세종 제조소",
      kind: "CONTRACT",
      ecountWarehouseCode: `${PREFIX}W-SJ`,
    },
  });

  await prisma.supplyRuleSet.create({
    data: {
      manufacturerId: mfr.id,
      versionNo: 1,
      status: "EFFECTIVE",
      effectiveAt: new Date("2026-01-01T00:00:00.000Z"),
      defaultType: "WT_CONSIGNED",
      createdBy: "m7p3-staff",
      rules: {
        create: [
          {
            materialItemId: matCode,
            procurementType: "WT_CONSIGNED",
            leadTimeDays: 14,
            orderMultiple: 100,
          },
        ],
      },
    },
  });

  await prisma.approverAssignment.create({
    data: {
      scope: "M7",
      approverId: "m7p3-approver",
      deputyId: "m7p3-deputy",
      reviewerId: "m7p3-ceo",
      validFrom: new Date("2026-01-01T00:00:00.000Z"),
    },
  });

  await prisma.stockSnapshotImport.create({
    data: {
      fileSha256: `${PREFIX}STOCK-SHA`,
      asOf: fixedNow,
      importedBy: "m7p3-staff",
      rows: {
        create: [
          {
            warehouseCode: mfr.ecountWarehouseCode,
            itemCode: matCode,
            qty: 0,
          },
        ],
      },
    },
  });

  // 2. Verify Phase 3 Rule:
  // "사급 미입고 잔량은 명세서 배분 수량(Allocation)이 아니라 세종 입고 확인 수량(Receipt)으로 뺀다."
  const vendor = await prisma.vendor.findFirstOrThrow({ where: { name: "좋은상자" } });
  const po = await prisma.purchaseOrder.create({
    data: {
      poNumber: `${PREFIX}PO-001`,
      vendorId: vendor.id,
      orderDate: "2026-12-01",
      requestedDeliveryDate: "2026-12-20",
      deliveryLocation: "세종 제조소",
      lines: {
        create: [
          {
            lineCode: `${PREFIX}POL-001`,
            itemId: matItem.id,
            itemName: matItem.name,
            unit: "ea",
            orderQty: 1000,
            unitPrice: 100,
            deliveryLocation: "세종 제조소",
            isConsigned: true,
          },
        ],
      },
    },
    include: { lines: true },
  });
  const poLine = po.lines[0];

  // Record FULL statement Allocation (1000) AND partial Sejong Receipt (300)!
  const stmt = await prisma.vendorStatement.create({
    data: {
      yearMonth: "2099-12",
      vendorId: vendor.id,
      vendorNameRaw: vendor.name,
      lines: {
        create: [
          {
            yearMonth: "2099-12",
            vendorId: vendor.id,
            vendorNameRaw: vendor.name,
            itemId: matItem.id,
            rawItemName: matItem.name,
            unit: "ea",
            billedQty: 1000,
            billedUnitPrice: 100,
            billedSupplyAmount: 100_000n,
            billedVatAmount: 10_000n,
            billedTotalAmount: 110_000n,
          },
        ],
      },
    },
    include: { lines: true },
  });
  await prisma.allocation.create({
    data: {
      yearMonth: "2099-12",
      statementLineId: stmt.lines[0].id,
      poLineId: poLine.id,
      statementQty: 1000,
      conversionFactor: 1,
      poUnitQty: 1000,
      poUnitPriceSnapshot: 100,
      billedPoUnitPrice: 100,
      unitPriceMatched: true,
      allocatedSupplyAmount: 100_000n,
      status: "CONFIRMED",
    },
  });
  await prisma.receipt.create({
    data: {
      receiptCode: `${PREFIX}RC-001`,
      poLineId: poLine.id,
      receiptDate: "2026-12-10",
      type: "RECEIPT",
      source: "MANUAL",
      quantity: 300,
      status: "CONFIRMED",
      deliveryLocation: "세종 제조소",
    },
  });

  const openPort = new PrismaOpenPurchasePort();
  const openList = await openPort.listOpen();
  const openRow = openList.find((x) => x.materialItemCode === matCode);
  if (!openRow || openRow.openQty.toString() !== "700") {
    throw new Error(
      `OpenPurchasePort rule failed: expected openQty=700 (1000 - 300 receipt, ignoring 1000 allocation), got ${openRow?.openQty}`
    );
  }
  console.log("1) OpenPurchasePort (세종 입고 확인 수량 300 차감, 명세서 배분 1000 미차감 -> 잔량 700) PASS");

  // 3. Full M7 Prisma Pipeline: BOM Upload -> Approve -> Activate -> Confirm Line -> MRP Run -> Completion -> Export & Confirm
  const bomBuf = await writeWorkbook([
    {
      name: SHEET_BOM,
      header: [...BOM_HEADER],
      rows: [
        [
          fgCode,
          "M7 테스트 완제품",
          1,
          "1",
          "3차 단상자",
          matCode,
          "M7 테스트 단상자",
          "",
          "",
          1,
          "EA",
          0,
          "2026-12-17",
          "E2E-REV1",
          "",
          "E2E!A2",
        ],
      ],
    },
    {
      name: SHEET_MATERIALS,
      header: [...MATERIAL_HEADER_REQUIRED],
      rows: [[matCode, "3차 단상자", "M7 테스트 단상자", "", "", "EA"]],
    },
  ]);

  const m7 = getM7({ now: () => fixedNow });
  const uploaded = await m7.bom.upload({
    file: bomBuf,
    fileName: "m7p3-bom.xlsx",
    uploadedBy: "m7p3-staff",
  });
  if (uploaded.createdVersionIds.length !== 1) {
    throw new Error(`BOM upload failed: ${JSON.stringify(uploaded.summary)}`);
  }
  const versionId = uploaded.createdVersionIds[0];
  await m7.bom.approve(versionId, "m7p3-approver", "승인");
  await m7.bom.runDailyActivation();
  const ver = await prisma.bomVersion.findUnique({ where: { id: versionId } });
  if (ver?.status !== "EFFECTIVE") {
    throw new Error(`BOM activation failed: status=${ver?.status}`);
  }
  console.log("2) BOM upload -> approve -> activate (Prisma) PASS");

  const prodOrder = await prisma.productionOrder.create({
    data: {
      orderNo: `${PREFIX}PROD-001`,
      manufacturerId: mfr.id,
      orderedOn: new Date("2026-12-17T00:00:00.000Z"),
      createdBy: "m7p3-staff",
      lines: {
        create: [
          {
            lineNo: 1,
            finishedItemId: fgCode,
            orderQty: 1000,
            dueDate: new Date("2027-01-10T00:00:00.000Z"),
            status: "DRAFT",
          },
        ],
      },
    },
    include: { lines: true },
  });
  const prodLineId = prodOrder.lines[0].id;

  const snap = await m7.planning.confirmLine(prodLineId, "m7p3-approver");
  if (snap.status !== "ACTIVE" || snap.lines.length !== 1) {
    throw new Error("Production line confirm snapshot failed");
  }
  console.log("3) ProductionOrderLine confirm + ACTIVE snapshot (DB trigger enforced) PASS");

  const mrp = await m7.planning.runMrp("m7p3-staff");
  const mrpLine = mrp.lines.find((l) => l.materialItemCode === matCode);
  if (
    !mrpLine ||
    mrpLine.openPurchase.toString() !== "700" ||
    mrpLine.netRequirement.toString() !== "300"
  ) {
    throw new Error(
      `MRP netting mismatch: openPurchase=${mrpLine?.openPurchase}, netRequirement=${mrpLine?.netRequirement}`
    );
  }
  console.log("4) MRP run (gross=1000, stock=0, openPurchase=700 -> netRequirement=300) PASS");

  const comp = await m7.planning.registerCompletion(prodLineId, {
    qty: 400,
    completedOn: "2026-12-17",
    sourceKey: `${PREFIX}COMP-1`,
    lotNo: "LOT-1",
    reversalOfId: null,
    enteredBy: "m7p3-staff",
  });
  if (!comp.postings || comp.postings.length !== 1 || comp.postings[0].qty.toString() !== "400") {
    throw new Error("Completion consumption posting failed");
  }

  const exported = await m7.planning.exportDeductions("m7p3-staff");
  if (!exported || exported.rowCount !== 1) {
    throw new Error("Deduction Excel export failed");
  }
  await m7.planning.confirmExport(exported.id, "m7p3-staff");
  console.log("5) Completion -> ConsumptionPosting -> ECOUNT Deduction Export & Confirm PASS");

  await cleanup();
  await restoreTriggers();
  console.log("ALL M7 PHASE 3 POSTGRESQL E2E CHECKS PASSED!");
}

main()
  .catch(async (err) => {
    console.error("[verify-m7-phase3-db] FAILED:", err);
    await cleanup().catch(() => {});
    await restoreTriggers().catch(() => {});
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
