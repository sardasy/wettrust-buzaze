import { prisma } from "../src/lib/prisma";
import {
  createPurchaseOrder,
  DeliveryLocationRequiredError,
  EvidenceRequiredError,
  generateClosingConfirmation,
  listExceptionReceipts,
  listOverdueUnrepliedOrders,
  markConfirmationSent,
  recordExceptionReceipt,
  submitConfirmationReply,
} from "../src/modules/procurement";

async function main() {
  console.log("=== Receipt Redesign & 1단계 Workflow PostgreSQL E2E Verification ===");

  const vendor = await prisma.vendor.findFirst({ where: { name: "좋은상자" } });
  if (!vendor) throw new Error("Seed vendor '좋은상자' not found");

  // Cleanup any prior 2026-12 test rows
  await prisma.closingConfirmation.deleteMany({ where: { yearMonth: "2026-12" } });
  await prisma.purchaseOrder.deleteMany({ where: { poNumber: { startsWith: "PO-202612-RD-" } } });

  // 1) Mandatory deliveryLocation + isConsigned on PO lines
  let locBlocked = false;
  try {
    await createPurchaseOrder({
      poNumber: "PO-202612-RD-ERR",
      vendorId: vendor.id,
      orderDate: "2026-12-01",
      requestedDeliveryDate: "2026-12-05",
      lines: [
        {
          lineCode: "POL-RD-ERR-01",
          itemName: "납품처 누락 품목",
          orderQty: 100,
          unitPrice: 500,
          deliveryLocation: "   ",
          isConsigned: true,
        },
      ],
    });
  } catch (err) {
    if (err instanceof DeliveryLocationRequiredError) locBlocked = true;
    else throw err;
  }
  if (!locBlocked) throw new Error("Expected DeliveryLocationRequiredError");
  console.log("1) Mandatory deliveryLocation & isConsigned check PASS");

  // Create 2 test POs: PO1 (for confirmation reply + warnings), PO2 (overdue > 14 days unreplied)
  const po1 = await createPurchaseOrder({
    poNumber: "PO-202612-RD-001",
    vendorId: vendor.id,
    orderDate: "2026-12-01",
    requestedDeliveryDate: "2026-12-10",
    lines: [
      {
        lineCode: "POL-RD-001-L1",
        itemName: "이너감 단상자 A",
        unit: "ea",
        orderQty: 1000,
        unitPrice: 500,
        taxType: "TAXABLE",
        deliveryLocation: "코스메카코리아(주)",
        isConsigned: true,
      },
    ],
  });

  const po2 = await createPurchaseOrder({
    poNumber: "PO-202612-RD-002",
    vendorId: vendor.id,
    orderDate: "2026-11-15",
    requestedDeliveryDate: "2026-11-25",
    lines: [
      {
        lineCode: "POL-RD-002-L1",
        itemName: "미회신 지연 단상자 B",
        unit: "ea",
        orderQty: 500,
        unitPrice: 400,
        taxType: "TAXABLE",
        deliveryLocation: "한국콜마(주)",
        isConsigned: true,
      },
    ],
  });

  if (!po1.lines[0].isConsigned || po1.lines[0].deliveryLocation !== "코스메카코리아(주)") {
    throw new Error("deliveryLocation / isConsigned not persisted on PurchaseOrderLine");
  }

  // 2) Overdue unreplied check: 2026-12-16 is 21 days after 2026-11-25 (> 14 days) -> PO2 MUST appear; PO1 is 6 days -> MUST NOT appear
  const overdueList = await listOverdueUnrepliedOrders("2026-12-16", 14);
  const hasPo2 = overdueList.some((x) => x.poNumber === "PO-202612-RD-002" && x.overdueDays === 7);
  const hasPo1 = overdueList.some((x) => x.poNumber === "PO-202612-RD-001");
  if (!hasPo2 || hasPo1) {
    throw new Error(`Overdue check failed: hasPo2=${hasPo2}, hasPo1=${hasPo1}`);
  }
  console.log("2) Overdue unreplied PO list (요청일 + 14일) PASS");

  // 3) Primary receipt confirmation via vendor confirmation reply + WARNING checks
  const draftConf = await generateClosingConfirmation({
    yearMonth: "2026-12",
    vendorId: vendor.id,
  });
  await markConfirmationSent(draftConf.id);

  const { confirmation: repliedConf, warnings } = await submitConfirmationReply({
    confirmationId: draftConf.id,
    replyDate: "2026-12-28",
    lines: [
      {
        // Replied 1,200 > PO remaining 1,000 -> WARNING (REPLY_EXCEEDS_PO_REMAINING), still confirms receipt!
        poLineId: po1.lines[0].id,
        itemName: po1.lines[0].itemName,
        repliedQty: 1200,
        unitPrice: 500,
        taxType: "TAXABLE",
      },
      {
        // Un-ordered item billed -> WARNING (UNORDERED_ITEM_BILLED)
        poLineId: null,
        itemName: "발주외 긴급 스티커",
        unit: "ea",
        repliedQty: 300,
        unitPrice: 100,
        taxType: "TAXABLE",
      },
    ],
  });

  const hasOverWarn = warnings.some(
    (w) => w.code === "REPLY_EXCEEDS_PO_REMAINING" && w.severity === "WARNING"
  );
  const hasUnorderedWarn = warnings.some(
    (w) => w.code === "UNORDERED_ITEM_BILLED" && w.severity === "WARNING"
  );
  // Supply: 1200*500 (600,000) + 300*100 (30,000) = 630,000; VAT = 63,000; Total = 693,000
  if (!hasOverWarn || !hasUnorderedWarn || repliedConf.totalAmount !== 693_000n) {
    throw new Error(
      `Confirmation reply failed: warns=${JSON.stringify(warnings)}, total=${repliedConf.totalAmount}`
    );
  }

  const confirmedReceipts = await prisma.receipt.findMany({
    where: { confirmationId: repliedConf.id, source: "CONFIRMATION_REPLY" },
  });
  if (confirmedReceipts.length !== 1 || Number(confirmedReceipts[0].quantity) !== 1200) {
    throw new Error("Expected 1 CONFIRMATION_REPLY receipt auto-confirmed for matched PO line");
  }
  console.log(
    `3) Confirmation reply auto-receipt & WARNINGs (REPLY_EXCEEDS_PO_REMAINING + UNORDERED_ITEM_BILLED) PASS`
  );

  // 4) Exception-only receipt (부족/불량/반품) requires reason + evidenceRef
  let evidenceBlocked = false;
  try {
    await recordExceptionReceipt({
      poLineId: po1.lines[0].id,
      receiptDate: "2026-12-29",
      exceptionType: "DEFECT",
      quantity: 50,
      reason: "인쇄 불량",
      evidenceRef: "  ", // missing -> MUST throw EvidenceRequiredError
    });
  } catch (err) {
    if (err instanceof EvidenceRequiredError) evidenceBlocked = true;
    else throw err;
  }
  if (!evidenceBlocked) throw new Error("Expected EvidenceRequiredError");

  await recordExceptionReceipt({
    poLineId: po1.lines[0].id,
    receiptDate: "2026-12-29",
    exceptionType: "DEFECT",
    quantity: 50,
    reason: "인쇄 번짐 불량",
    evidenceRef: "2026-12-29 코스메카 김대리 메일(불량사진.pdf)",
  });
  const exList = await listExceptionReceipts("2026-12");
  if (
    exList.length !== 1 ||
    exList[0].source !== "EXCEPTION_DEFECT" ||
    !exList[0].evidenceRef?.includes("코스메카")
  ) {
    throw new Error("Exception receipt with evidenceRef not persisted properly");
  }
  console.log("4) Exception-only receipt (부족·불량·반품 + 제조소 연락 근거) PASS");

  // Cleanup test data so 2026-11 workspace stays clean
  await prisma.closingConfirmation.deleteMany({ where: { yearMonth: "2026-12" } });
  await prisma.purchaseOrder.deleteMany({ where: { poNumber: { startsWith: "PO-202612-RD-" } } });

  console.log("ALL RECEIPT REDESIGN & 1단계 WORKFLOW CHECKS PASSED IN POSTGRESQL!");
}

main()
  .catch((err) => {
    console.error("[verify-receipt-redesign-db] FAILED:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
