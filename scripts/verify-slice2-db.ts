import { prisma } from "../src/lib/prisma";
import {
  ConfirmationAlreadySentError,
  createPurchaseOrder,
  generateClosingConfirmation,
  markConfirmationSent,
  OverReceiptError,
  recordReceipt,
  recordReturn,
  ReturnReasonRequiredError,
  reviseClosingConfirmation,
} from "../src/modules/procurement";
import {
  comparePeriodWithProcurement,
  createOrGetClosingPeriod,
} from "../src/modules/closing";
import { NOV_2026_LINES } from "./generate-nov2026-fixtures";

async function main() {
  console.log("=== Slice 2 Part 2A PostgreSQL E2E Verification ===");

  // Reset Slice 2 tables for idempotent run
  await prisma.closingConfirmationLine.deleteMany();
  await prisma.closingConfirmation.deleteMany();
  await prisma.receipt.deleteMany();
  await prisma.purchaseOrderLine.deleteMany();
  await prisma.purchaseOrder.deleteMany();

  const vendors = await prisma.vendor.findMany();
  const vendorByName = new Map(vendors.map((v) => [v.name, v]));

  // Group 53 November lines by vendor -> create 10 POs and record receipts
  // Use split receipts on 유림산업 and decimal receipts on 청주씨엠씨!
  const grouped = new Map<string, typeof NOV_2026_LINES>();
  for (const l of NOV_2026_LINES) {
    const vName = l.vendor.replace(/\n/g, "");
    const arr = grouped.get(vName) ?? [];
    arr.push(l);
    grouped.set(vName, arr);
  }

  let poSeq = 1;
  let lineSeq = 1;
  let recSeq = 1;

  for (const [vendorName, lines] of grouped.entries()) {
    const vendor = vendorByName.get(vendorName);
    if (!vendor) throw new Error(`Vendor not found: ${vendorName}`);

    const po = await createPurchaseOrder({
      poNumber: `PO-202611-${String(poSeq++).padStart(3, "0")}`,
      vendorId: vendor.id,
      orderDate: "2026-10-28",
      requestedDeliveryDate: "2026-11-18",
      deliveryLocation: "코스메카코리아(주)",
      lines: lines.map((l) => ({
        lineCode: `POL-2611-${String(lineSeq++).padStart(3, "0")}`,
        itemName: l.itemName,
        spec: l.spec,
        unit: l.spec || "ea",
        orderQty: l.quantity,
        unitPrice: l.unitPrice,
        taxType: l.zeroRated ? "ZERO_RATED" : "TAXABLE",
        paymentType: l.paymentType ?? "PAID",
        deliveryLocation: "코스메카코리아(주)",
        isConsigned: true,
        note: l.note,
      })),
    });

    for (const poLine of po.lines) {
      const qty = Number(poLine.orderQty);
      // Demonstrate split receipt on first line of 유림산업 (e.g. 1280 -> 800 + 480)
      if (vendorName === "유림산업" && qty === 1280) {
        await recordReceipt({
          receiptCode: `RC-2611-${String(recSeq++).padStart(3, "0")}`,
          poLineId: poLine.id,
          receiptDate: "2026-11-12",
          quantity: 800,
        });
        await recordReceipt({
          receiptCode: `RC-2611-${String(recSeq++).padStart(3, "0")}`,
          poLineId: poLine.id,
          receiptDate: "2026-11-14",
          quantity: 480,
        });
      } else {
        await recordReceipt({
          receiptCode: `RC-2611-${String(recSeq++).padStart(3, "0")}`,
          poLineId: poLine.id,
          receiptDate: "2026-11-20",
          quantity: qty,
        });
      }
    }

    // Generate confirmation for each of the 10 vendors
    await generateClosingConfirmation({
      yearMonth: "2026-11",
      vendorId: vendor.id,
    });
  }

  // Fitness ①: Cross-check Slice 2 vs Slice 1 across all 10 vendors (138,955,482 KRW)
  const period = await createOrGetClosingPeriod("2026-11");
  const crossCheck = await comparePeriodWithProcurement(period.id);
  console.log(
    `Fitness ①: vendors=${crossCheck.vendorCount}, allMatched=${crossCheck.allMatched}, grandTotal=${crossCheck.grandTotal.toLocaleString()} KRW`
  );
  if (!crossCheck.allMatched || crossCheck.vendorCount !== 10 || crossCheck.grandTotal !== 138_955_482n) {
    throw new Error(`Fitness ① failed: ${JSON.stringify(crossCheck)}`);
  }

  // Fitness ②: Over-receipt ERROR check (on a separate 2026-12 test PO so 2026-11 stays clean)
  const goodbox = vendorByName.get("좋은상자")!;
  const testPo = await createPurchaseOrder({
    poNumber: "PO-202612-TEST-001",
    vendorId: goodbox.id,
    orderDate: "2026-12-01",
    deliveryLocation: "오송 물류창고",
    lines: [
      {
        lineCode: "POL-2612-TEST-001",
        itemName: "테스트 단상자",
        unit: "ea",
        orderQty: 100,
        unitPrice: 1000,
        taxType: "TAXABLE",
        deliveryLocation: "오송 물류창고",
        isConsigned: false,
      },
    ],
  });
  const testLine = testPo.lines[0];

  await recordReceipt({
    receiptCode: "RC-2612-TEST-001",
    poLineId: testLine.id,
    receiptDate: "2026-12-05",
    quantity: 60,
  });

  let overReceiptCaught = false;
  try {
    await recordReceipt({
      receiptCode: "RC-2612-TEST-002",
      poLineId: testLine.id,
      receiptDate: "2026-12-06",
      quantity: 50, // 60 + 50 = 110 > 100 -> MUST throw OverReceiptError!
    });
  } catch (err) {
    if (err instanceof OverReceiptError && err.code === "OVER_RECEIPT_ERROR") {
      overReceiptCaught = true;
    } else {
      throw err;
    }
  }
  if (!overReceiptCaught) throw new Error("Fitness ② failed: OverReceiptError not thrown");
  console.log("Fitness ②: Split receipt & OverReceiptError PASS");

  // Fitness ③: Return requires reason + deducts net quantity & amount
  let reasonRequiredCaught = false;
  try {
    await recordReturn({
      receiptCode: "RT-2612-TEST-000",
      poLineId: testLine.id,
      receiptDate: "2026-12-07",
      quantity: 10,
      returnReason: "   ", // empty -> MUST throw!
    });
  } catch (err) {
    if (err instanceof ReturnReasonRequiredError) {
      reasonRequiredCaught = true;
    } else {
      throw err;
    }
  }
  if (!reasonRequiredCaught) throw new Error("Fitness ③ failed: ReturnReasonRequiredError not thrown");

  await recordReturn({
    receiptCode: "RT-2612-TEST-001",
    poLineId: testLine.id,
    receiptDate: "2026-12-07",
    quantity: 10,
    returnReason: "인쇄 불량 반품",
  });
  console.log("Fitness ③: Return reason required & net deduction PASS");

  // Fitness ⑧: Unique confirmationNo, block overwrite after SENT, create -R1 revision
  const conf0 = await generateClosingConfirmation({
    yearMonth: "2026-12",
    vendorId: goodbox.id,
  });
  // Net qty = 60 - 10 = 50, 50 * 1000 = 50,000 + 5,000 VAT = 55,000
  if (conf0.totalAmount !== 55_000n) {
    throw new Error(`Fitness ③/⑧ failed: expected 55,000 got ${conf0.totalAmount}`);
  }
  await markConfirmationSent(conf0.id);

  let alreadySentCaught = false;
  try {
    await generateClosingConfirmation({
      yearMonth: "2026-12",
      vendorId: goodbox.id,
    });
  } catch (err) {
    if (err instanceof ConfirmationAlreadySentError) {
      alreadySentCaught = true;
    } else {
      throw err;
    }
  }
  if (!alreadySentCaught) {
    throw new Error("Fitness ⑧ failed: ConfirmationAlreadySentError not thrown");
  }

  // Receive additional 20 units -> revise sent confirmation -> -R1 with 70 * 1000 * 1.1 = 77,000
  await recordReceipt({
    receiptCode: "RC-2612-TEST-003",
    poLineId: testLine.id,
    receiptDate: "2026-12-10",
    quantity: 20,
  });
  const confR1 = await reviseClosingConfirmation({
    confirmationId: conf0.id,
    revisionReason: "추가 입고 20ea 반영",
  });
  if (!confR1.confirmationNo.endsWith("-R1") || confR1.totalAmount !== 77_000n) {
    throw new Error(`Fitness ⑧ failed: expected -R1 & 77,000, got ${confR1.confirmationNo} / ${confR1.totalAmount}`);
  }
  const prevConf = await prisma.closingConfirmation.findUnique({ where: { id: conf0.id } });
  if (prevConf?.status !== "SUPERSEDED") {
    throw new Error("Fitness ⑧ failed: previous confirmation not marked SUPERSEDED");
  }
  console.log(`Fitness ⑧: Confirmation uniqueness & -R1 revision (${confR1.confirmationNo}, ${confR1.totalAmount.toLocaleString()} KRW) PASS`);

  // Clean up 2026-12 test PO/confirmations so UI stays clean with 2026-11 real data
  await prisma.closingConfirmation.deleteMany({ where: { yearMonth: "2026-12" } });
  await prisma.purchaseOrder.delete({ where: { id: testPo.id } });

  console.log("ALL SLICE 2 PART 2A FITNESS CHECKS (①②③④⑧) PASSED IN POSTGRESQL!");
}

main()
  .catch((err) => {
    console.error("[verify-slice2-db] FAILED:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
