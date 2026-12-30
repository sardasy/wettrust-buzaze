import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const temp = await vi.hoisted(async () => {
  process.env.M7_SESSION_SECRET =
    "test-secret-for-q06-q07-mrp-trace-must-be-at-least-32-chars";
  process.env.M7_USERS = "qa-auditor:test-password-1234:MASTER";
  const { createTempSchema } = await import("./support/temp-schema");
  const t = await createTempSchema("q06_q07");
  if (!t) throw new Error("테스트용 임시 스키마 생성에 실패했습니다.");
  process.env.DATABASE_URL = t.url;
  return t;
});

const { prisma } = await import("@/lib/prisma");
const { createM7SessionToken, M7_SESSION_COOKIE } = await import(
  "@/lib/m7-session"
);
const { dec } = await import("@/modules/m7/shared/decimal");
const { runMrp } = await import("@/modules/m7/mrp/netting");
const { calculateOrderLineForecast, summarizeMaterialPoSettlement } =
  await import("@/modules/m7/release");
const { POST: runMrpRoute } = await import("@/app/api/m7/mrp/run/route");
const { POST: adoptMrpRoute } = await import("@/app/api/m7/mrp/adopt/route");
const { POST: postReceiptsRoute } = await import(
  "@/app/api/procurement/receipts/route"
);
const { GET: getLineTraceRoute } = await import(
  "@/app/api/m7/production-lines/[id]/trace/route"
);

function authHeaders(extra: Record<string, string> = {}) {
  const token = createM7SessionToken("qa-auditor", "MASTER");
  return {
    cookie: `${M7_SESSION_COOKIE}=${token}`,
    ...extra,
  };
}

afterAll(async () => {
  await prisma.$disconnect();
  await temp.drop();
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "SuggestionAdoption",
      "MrpRunLine",
      "MrpRun",
      "ConsumptionPosting",
      "ProductionCompletion",
      "RequirementLine",
      "RequirementSnapshot",
      "ProductionOrderLine",
      "CustomerOrderEditLog",
      "CustomerOrderLine",
      "OrderIntakeQueueItem",
      "CustomerOrder",
      "OrderIntakeDocument",
      "ProductionOrder",
      "SupplyRule",
      "SupplyRuleSet",
      "BomLine",
      "BomVersion",
      "BomUploadBatch",
      "StockSnapshotRow",
      "StockSnapshotImport",
      "WarehouseTransfer",
      "ShipmentLine",
      "ShipmentReportBatch",
      "ReleaseDecision",
      "LotEvidence",
      "Lot",
      "Allocation",
      "StatementLine",
      "VendorStatement",
      "Receipt",
      "PurchaseOrderLine",
      "PurchaseOrder",
      "ClosingPeriod",
      "Vendor",
      "Manufacturer",
      "Item"
    RESTART IDENTITY CASCADE
  `);
});

describe("Q06 (GAP-01 · GAP-02 · DEC-01 결정 전 처리): 실재고 기준일·도착일 분리 및 과소 발주 차단", () => {
  it("순수 runMrp: 소요 100, 실재고(기준일 12-20) 60(기입고 40 포함), 미귀속 발주(납기 12-18) 40이면 부족량이 0이 아니라 40으로 산출되고 귀속 보류가 켜진다", () => {
    const baseDemand = [
      {
        poLineId: "pol-1",
        manufacturerId: "mfr-nn",
        dueDate: "2027-01-05",
        status: "CONFIRMED" as const,
        orderQty: 100,
        completedQty: 0,
        lines: [
          {
            id: "rl-1",
            bomLineNo: "1",
            materialItemCode: "MAT-BOX-01",
            stage: "UNIT_BOX" as const,
            procurementType: "WT_CONSIGNED" as const,
            bomUnit: "EA",
            qtyPerBase: dec(1),
            baseQty: 1,
            lossRatePct: dec(0),
            containerRule: "PROPORTIONAL" as const,
            innerPerCarton: null,
            stockUnit: "EA",
            conversionFactor: dec(1),
            grossStockQty: dec(100),
            tracked: true,
          },
        ],
      },
    ];

    // 1) 귀속 미확인 상태: 실재고 60 + 납기(12-18) <= 기준일(12-20)인 미입고 발주 40
    const pendingRes = runMrp({
      today: "2026-12-21",
      stockSnapshotId: "snap-1",
      stockAsOfByWarehouse: { "W-NN": "2026-12-20" },
      warehouseOf: { "mfr-nn": "W-NN" },
      stock: [{ warehouseCode: "W-NN", itemCode: "MAT-BOX-01", qty: dec(60), usable: true }],
      unpostedPostings: [],
      openPurchases: [
        {
          materialItemCode: "MAT-BOX-01",
          manufacturerId: "mfr-nn",
          openQty: dec(40),
          expectedDate: "2026-12-18",
          rawDeliveryDate: "2026-12-18",
          unreceivedAsOfDate: null,
        },
      ],
      demands: baseDemand,
    });

    expect(pendingRes.lines).toHaveLength(1);
    expect(pendingRes.lines[0].projectedStock.toString()).toBe("60");
    expect(pendingRes.lines[0].openPurchase.toString()).toBe("0");
    expect(pendingRes.lines[0].unattributedOpenPurchase?.toString()).toBe("40");
    expect(pendingRes.lines[0].netRequirement.toString()).toBe("40");
    expect(pendingRes.lines[0].suggestedQty.toString()).toBe("40");
    expect(pendingRes.lines[0].attributionPending).toBe(true);

    // 2) 기준일(12-20) 현재 실제로 미입고임을 확정한 경우(unreceivedAsOfDate = 2026-12-20) → 예정 입고 40 반영하여 부족량 0
    const confirmedUnreceivedRes = runMrp({
      today: "2026-12-21",
      stockSnapshotId: "snap-1",
      stockAsOfByWarehouse: { "W-NN": "2026-12-20" },
      warehouseOf: { "mfr-nn": "W-NN" },
      stock: [{ warehouseCode: "W-NN", itemCode: "MAT-BOX-01", qty: dec(60), usable: true }],
      unpostedPostings: [],
      openPurchases: [
        {
          materialItemCode: "MAT-BOX-01",
          manufacturerId: "mfr-nn",
          openQty: dec(40),
          expectedDate: "2026-12-18",
          rawDeliveryDate: "2026-12-18",
          unreceivedAsOfDate: "2026-12-20",
        },
      ],
      demands: baseDemand,
    });

    expect(confirmedUnreceivedRes.lines[0].openPurchase.toString()).toBe("40");
    expect(confirmedUnreceivedRes.lines[0].netRequirement.toString()).toBe("0");
    expect(confirmedUnreceivedRes.lines[0].suggestedQty.toString()).toBe("0");
    expect(Boolean(confirmedUnreceivedRes.lines[0].attributionPending)).toBe(false);
  });

  it("DB · API 통합: 미귀속 발주가 있으면 /api/m7/mrp/adopt가 409 ATTRIBUTION_REQUIRED로 보류하고, 뒤늦게 등록해도 arrivedDate(12-18)로 재고 이중 가산을 막아 부족량 40을 정확히 발주 전환한다", async () => {
    const fg = await prisma.item.create({
      data: {
        ecountCode: "FG-INC-10",
        name: "인클리어 10개입",
        category: "FINISHED",
        kind: "FINISHED",
        unit: "EA",
      },
    });
    const mat = await prisma.item.create({
      data: {
        ecountCode: "MAT-BOX-10",
        name: "인클리어 단상자",
        category: "PACKAGING",
        kind: "MATERIAL",
        unit: "EA",
        defaultUnitPrice: 250,
      },
    });
    const mfr = await prisma.manufacturer.create({
      data: {
        code: "NN",
        name: "뉴앤뉴",
        kind: "CONTRACT",
        ecountWarehouseCode: "W-NN",
      },
    });
    const vendor = await prisma.vendor.create({
      data: {
        name: "좋은상자",
        businessRegNo: "123-45-67890",
        businessRegNoDigits: "1234567890",
        taxType: "TAXABLE",
      },
    });

    const batch = await prisma.bomUploadBatch.create({
      data: {
        fileName: "bom.xlsx",
        fileSha256: "sha-bom-q06",
        fileBlobKey: "blob-bom-q06",
        templateVersion: "v1",
        status: "VALIDATED",
        header: {},
        uploadedBy: "qa-auditor",
      },
    });
    const bomVer = await prisma.bomVersion.create({
      data: {
        finishedItemId: fg.ecountCode!,
        versionNo: 1,
        status: "DRAFT",
        baseQty: 1,
        contentHash: "hash-bom-q06",
        sourceDoc: "BOM-Q06",
        batchId: batch.id,
        createdBy: "qa-auditor",
      },
    });
    await prisma.bomLine.create({
      data: {
        versionId: bomVer.id,
        lineNo: "1",
        stage: "UNIT_BOX",
        materialItemId: mat.ecountCode!,
        qtyPerBase: 1,
        unit: "EA",
      },
    });
    await prisma.bomVersion.update({
      where: { id: bomVer.id },
      data: { status: "EFFECTIVE" },
    });
    const ruleSet = await prisma.supplyRuleSet.create({
      data: {
        manufacturerId: mfr.id,
        versionNo: 1,
        status: "EFFECTIVE",
        defaultType: "WT_CONSIGNED",
        createdBy: "qa-auditor",
      },
    });

    const prodOrder = await prisma.productionOrder.create({
      data: {
        orderNo: "PO-PROD-Q06",
        manufacturerId: mfr.id,
        orderedOn: new Date("2026-12-15T00:00:00.000Z"),
        createdBy: "qa-auditor",
      },
    });
    const prodLine = await prisma.productionOrderLine.create({
      data: {
        orderId: prodOrder.id,
        lineNo: 1,
        finishedItemId: fg.ecountCode!,
        orderQty: 100,
        dueDate: new Date("2027-01-10T00:00:00.000Z"),
        status: "CONFIRMED",
        confirmedBy: "qa-auditor",
        confirmedAt: new Date("2026-12-15T01:00:00.000Z"),
        snapshots: {
          create: [
            {
              bomVersionId: bomVer.id,
              supplyRuleSetId: ruleSet.id,
              orderQty: 100,
              baseQty: 1,
              status: "ACTIVE",
              fixedBy: "qa-auditor",
              lines: {
                create: [
                  {
                    bomLineNo: "1",
                    materialItemId: mat.ecountCode!,
                    stage: "UNIT_BOX",
                    procurementType: "WT_CONSIGNED",
                    bomUnit: "EA",
                    qtyPerBase: 1,
                    lossRatePct: 0,
                    containerRule: "PROPORTIONAL",
                    stockUnit: "EA",
                    conversionFactor: 1,
                    grossStockQty: 100,
                    tracked: true,
                  },
                ],
              },
            },
          ],
        },
      },
    });
    expect(prodLine.id).toBeTruthy();

    // 창고 실재고 기준일 2026-12-20: 60 EA (12-18 도착분 40 EA가 이미 포함된 상태)
    await prisma.stockSnapshotImport.create({
      data: {
        fileSha256: "sha-stock-q06",
        asOf: new Date("2026-12-20T00:00:00.000Z"),
        importedBy: "qa-auditor",
        warehouseAsOf: { "W-NN": { asOf: "2026-12-20", importId: "imp-1" } },
        rows: {
          create: [
            {
              warehouseCode: "W-NN",
              itemCode: mat.ecountCode!,
              qty: 60,
              usable: true,
            },
          ],
        },
      },
    });

    // 기존 사급 발주 40 EA (납기요청일 2026-12-18 <= 기준일 2026-12-20, 아직 입고 확인 전)
    const oldPo = await prisma.purchaseOrder.create({
      data: {
        poNumber: "PO-MAT-OLD-40",
        vendorId: vendor.id,
        orderDate: "2026-12-10",
        requestedDeliveryDate: "2026-12-18",
        deliveryLocation: "뉴앤뉴",
        status: "CONFIRMED",
      },
    });
    const oldPoLine = await prisma.purchaseOrderLine.create({
      data: {
        orderId: oldPo.id,
        lineCode: "PO-MAT-OLD-40-1",
        itemId: mat.id,
        itemName: mat.name,
        unit: "EA",
        orderQty: 40,
        unitPrice: 250,
        isConsigned: true,
        manufacturerId: mfr.id,
        deliveryLocation: "뉴앤뉴",
      },
    });

    // 1) MRP 실행 → 과소 발주(0) 대신 부족량 40 산출
    const runRes1 = await runMrpRoute(
      new Request("http://localhost/api/m7/mrp/run", {
        method: "POST",
        headers: authHeaders(),
      })
    );
    expect(runRes1.status).toBe(200);
    const mrp1 = await runRes1.json();
    expect(mrp1.lines).toHaveLength(1);
    expect(Number(mrp1.lines[0].suggestedQty)).toBe(40);
    const run1DbLine = await prisma.mrpRunLine.findFirstOrThrow({
      where: { runId: mrp1.id },
    });

    // 2) 귀속 미확인 상태에서 발주 전환 시도 → 409 ATTRIBUTION_REQUIRED 보류!
    const adoptBlocked = await adoptMrpRoute(
      new Request("http://localhost/api/m7/mrp/adopt", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          mrpRunLineIds: [run1DbLine.id],
          orderDate: "2026-12-21",
          deliveryDate: "2026-12-28",
          vendorByMaterial: { [mat.ecountCode!]: vendor.id },
        }),
      })
    );
    expect(adoptBlocked.status).toBe(409);
    const blockedJson = await adoptBlocked.json();
    expect(blockedJson.code).toBe("ATTRIBUTION_REQUIRED");
    expect(await prisma.purchaseOrder.count()).toBe(1); // 신규 발주 생성 0건

    // 3) 12-21에 입고 확인을 뒤늦게 등록하되 실제 도착일(arrivedDate)을 12-18로 분리 기록
    const recRes = await postReceiptsRoute(
      new NextRequest("http://localhost/api/procurement/receipts", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          receiptCode: "REC-Q06-OLD-40",
          poLineId: oldPoLine.id,
          arrivedDate: "2026-12-18",
          receiptDate: "2026-12-21",
          quantity: 40,
          type: "RECEIPT",
        }),
      })
    );
    expect(recRes.status).toBe(201);
    const recJson = await recRes.json();
    expect(recJson.receipt.arrivedDate).toBe("2026-12-18");
    expect(recJson.receipt.receiptDate).toBe("2026-12-21");
    expect(recJson.receipt.registeredBy).toBe("qa-auditor");

    // 4) MRP 재실행 → receiptDate가 12-21이어도 arrivedDate(12-18 <= 12-20) 기준이므로 실재고 60에 이중 가산되지 않고 부족량 40 유지!
    const runRes2 = await runMrpRoute(
      new Request("http://localhost/api/m7/mrp/run", {
        method: "POST",
        headers: authHeaders(),
      })
    );
    expect(runRes2.status).toBe(200);
    const mrp2 = await runRes2.json();
    expect(Number(mrp2.lines[0].projectedStock)).toBe(60);
    expect(Number(mrp2.lines[0].suggestedQty)).toBe(40);
    const run2DbLine = await prisma.mrpRunLine.findFirstOrThrow({
      where: { runId: mrp2.id },
    });

    // 5) 귀속 해소 후 발주 전환 → 200 성공 및 40 EA 발주서 생성
    const adoptOk = await adoptMrpRoute(
      new Request("http://localhost/api/m7/mrp/adopt", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          mrpRunLineIds: [run2DbLine.id],
          orderDate: "2026-12-21",
          deliveryDate: "2026-12-28",
          vendorByMaterial: { [mat.ecountCode!]: vendor.id },
        }),
      })
    );
    expect(adoptOk.status).toBe(200);
    const adoptJson = await adoptOk.json();
    expect(adoptJson.orders).toHaveLength(1);
    expect(adoptJson.adoptedCount).toBe(1);
    const createdPoLine = await prisma.purchaseOrderLine.findFirstOrThrow({
      where: { orderId: adoptJson.orders[0].id },
    });
    expect(Number(createdPoLine.orderQty)).toBe(40);
  });
});

describe("Q07 (TRACE-01 · TRACE-02): 발주행 중심 주문~정산 전체 이력 역추적 및 1,000개 전망 공식", () => {
  it("MASTER-PRD 1,000개 인수 기준: 미귀속 입고 350일 때는 전망 합계를 숨기고, 귀속 후에는 실재고 800 불변 + 미생산 400 + 완료미입고 250 = 전망 1,450이며 창고이동을 재차감하지 않는다", () => {
    // 1) 미귀속 입고 350 존재 → 전망 합계 숨김, 실재고 800 불변
    const hidden = calculateOrderLineForecast({
      orderedQty: 1000,
      completedQty: 600,
      warehouseOnHandQty: 800,
      attributedWarehouseReceiptQty: 0,
      unattributedWarehouseReceiptQty: 350,
    });
    expect(hidden.warehouseOnHandQty).toBe(800);
    expect(hidden.remainingProductionQty).toBe(400);
    expect(hidden.forecastHidden).toBe(true);
    expect(hidden.completedUnreceivedQty).toBeNull();
    expect(hidden.projectedStockQty).toBeNull();

    // 2) 입고분 350 발주행 귀속 확인 + 이후 창고이동 200 발생 → 창고이동 재차감 없이 전망 1,450 유지
    const attributed = calculateOrderLineForecast({
      orderedQty: 1000,
      completedQty: 600,
      warehouseOnHandQty: 800,
      attributedWarehouseReceiptQty: 350,
      unattributedWarehouseReceiptQty: 0,
      subsequentTransferQty: 200,
    });
    expect(attributed.warehouseOnHandQty).toBe(800);
    expect(attributed.effectiveCompletedQty).toBe(600);
    expect(attributed.remainingProductionQty).toBe(400);
    expect(attributed.completedUnreceivedQty).toBe(250);
    expect(attributed.forecastHidden).toBe(false);
    expect(attributed.projectedStockQty).toBe(1450);
  });

  it("수량과 금액 분리: 부분 정산·미지급·연결 누락·마감 확정을 구분하고 중복 합산이나 수량 변조를 일으키지 않는다", () => {
    const unlinked = summarizeMaterialPoSettlement({
      poLineId: "pol-mat-1",
      orderedQty: 1000,
      receivedNetQty: 1000,
      allocations: [],
    });
    expect(unlinked.settlementState).toBe("UNLINKED");
    expect(unlinked.orderedQty).toBe(1000);
    expect(unlinked.receivedNetQty).toBe(1000);

    const partial = summarizeMaterialPoSettlement({
      poLineId: "pol-mat-1",
      orderedQty: 1000,
      receivedNetQty: 1000,
      allocations: [
        {
          allocationId: "alloc-1",
          poLineId: "pol-mat-1",
          yearMonth: "2026-12",
          status: "CONFIRMED",
          poUnitQty: 600,
          allocatedSupplyAmount: 150_000n,
          periodClosed: false,
          invoiceVerified: false,
        },
        // 동일 allocationId 중복 입력 시 1회만 집계
        {
          allocationId: "alloc-1",
          poLineId: "pol-mat-1",
          yearMonth: "2026-12",
          status: "CONFIRMED",
          poUnitQty: 600,
          allocatedSupplyAmount: 150_000n,
          periodClosed: false,
          invoiceVerified: false,
        },
      ],
    });
    expect(partial.settlementState).toBe("PARTIAL_SETTLED");
    expect(partial.settledQty).toBe(600);
    expect(partial.settledSupplyAmount).toBe(150_000n);
    expect(partial.receivedNetQty).toBe(1000); // 입고 수량 불변

    const unpaid = summarizeMaterialPoSettlement({
      poLineId: "pol-mat-1",
      orderedQty: 1000,
      receivedNetQty: 1000,
      allocations: [
        {
          allocationId: "alloc-1",
          poLineId: "pol-mat-1",
          yearMonth: "2026-12",
          status: "CONFIRMED",
          poUnitQty: 1000,
          allocatedSupplyAmount: 250_000n,
          periodClosed: false,
          invoiceVerified: true,
        },
      ],
    });
    expect(unpaid.settlementState).toBe("UNPAID");

    const paidClosed = summarizeMaterialPoSettlement({
      poLineId: "pol-mat-1",
      orderedQty: 1000,
      receivedNetQty: 1000,
      allocations: [
        {
          allocationId: "alloc-1",
          poLineId: "pol-mat-1",
          yearMonth: "2026-12",
          status: "CONFIRMED",
          poUnitQty: 1000,
          allocatedSupplyAmount: 250_000n,
          periodClosed: true,
          invoiceVerified: true,
        },
      ],
    });
    expect(paidClosed.settlementState).toBe("PAID_CLOSED");
  });

  it("GET /api/m7/production-lines/[id]/trace: 발주행 하나에서 고객 주문 원문·변경이력·BOM 스냅숏·부자재 입고·LOT·출하·정산 상태와 1,000개 전망을 일관되게 재구성한다", async () => {
    const fg = await prisma.item.create({
      data: {
        ecountCode: "FG-TRACE-01",
        name: "인클리어 추적검증 완제품",
        category: "FINISHED",
        kind: "FINISHED",
        unit: "EA",
      },
    });
    const mat = await prisma.item.create({
      data: {
        ecountCode: "MAT-TRACE-01",
        name: "추적검증 파우치",
        category: "PACKAGING",
        kind: "MATERIAL",
        unit: "EA",
      },
    });
    const mfr = await prisma.manufacturer.create({
      data: {
        code: "NN",
        name: "뉴앤뉴",
        kind: "CONTRACT",
        ecountWarehouseCode: "W-NN",
      },
    });
    const vendor = await prisma.vendor.create({
      data: {
        name: "유림산업",
        businessRegNo: "234-56-78901",
        businessRegNoDigits: "2345678901",
        taxType: "TAXABLE",
      },
    });

    const doc = await prisma.orderIntakeDocument.create({
      data: {
        fileName: "buyer-order-1000.pdf",
        mimeType: "application/pdf",
        sizeBytes: 128,
        sha256: "sha-doc-trace-1000",
        contentBytes: Buffer.from("%PDF-1.4\n%%EOF"),
        uploadedBy: "qa-auditor",
      },
    });
    const prodOrder = await prisma.productionOrder.create({
      data: {
        orderNo: "PROD-TRACE-1000",
        manufacturerId: mfr.id,
        orderedOn: new Date("2026-12-01T00:00:00.000Z"),
        createdBy: "qa-auditor",
      },
    });
    const custOrder = await prisma.customerOrder.create({
      data: {
        orderNo: "BUYER-2026-1000",
        normalizedOrderNo: "BUYER-2026-1000",
        customerKey: "CUST-NOVELS",
        customerName: "(주)노블스",
        dueDate: new Date("2026-12-30T00:00:00.000Z"),
        fileSha256: "sha-doc-trace-1000",
        documentId: doc.id,
        status: "CONVERTED",
        receivedBy: "qa-auditor",
        productionOrderId: prodOrder.id,
        lines: {
          create: [
            {
              lineNo: 1,
              rawName: "인클리어 추적검증 완제품",
              eaQty: 1000,
              finishedItemCode: fg.ecountCode!,
              matched: true,
            },
          ],
        },
        editLogs: {
          create: [
            {
              lineNo: 1,
              field: "dueDate",
              beforeValue: "2026-12-28",
              afterValue: "2026-12-30",
              reason: "바이어 납기 조정 합의",
              editedBy: "qa-auditor",
            },
          ],
        },
      },
    });
    expect(custOrder.id).toBeTruthy();

    const prodLine = await prisma.productionOrderLine.create({
      data: {
        orderId: prodOrder.id,
        lineNo: 1,
        finishedItemId: fg.ecountCode!,
        orderQty: 1000,
        completedQty: 600,
        dueDate: new Date("2026-12-30T00:00:00.000Z"),
        status: "IN_PRODUCTION",
        confirmedBy: "qa-auditor",
        confirmedAt: new Date("2026-12-02T00:00:00.000Z"),
        snapshots: {
          create: [
            {
              bomVersionId: "bom-v1",
              supplyRuleSetId: "rule-v1",
              orderQty: 1000,
              baseQty: 1,
              status: "ACTIVE",
              fixedBy: "qa-auditor",
              lines: {
                create: [
                  {
                    bomLineNo: "1",
                    materialItemId: mat.ecountCode!,
                    stage: "POUCH",
                    procurementType: "WT_CONSIGNED",
                    bomUnit: "EA",
                    qtyPerBase: 1,
                    lossRatePct: 0,
                    containerRule: "PROPORTIONAL",
                    stockUnit: "EA",
                    conversionFactor: 1,
                    grossStockQty: 1000,
                    tracked: true,
                  },
                ],
              },
            },
          ],
        },
      },
    });

    // 부자재 발주 1,000 EA, 실입고 1,000 EA, 부분 정산 600 EA (수량은 1,000 불변, 정산만 PARTIAL_SETTLED)
    const matPo = await prisma.purchaseOrder.create({
      data: {
        poNumber: "PO-MAT-TRACE-1",
        vendorId: vendor.id,
        orderDate: "2026-12-03",
        requestedDeliveryDate: "2026-12-10",
        deliveryLocation: "뉴앤뉴",
        status: "CONFIRMED",
      },
    });
    const matPoLine = await prisma.purchaseOrderLine.create({
      data: {
        orderId: matPo.id,
        lineCode: "PO-MAT-TRACE-1-L1",
        itemId: mat.id,
        itemName: mat.name,
        unit: "EA",
        orderQty: 1000,
        unitPrice: 100,
        isConsigned: true,
        manufacturerId: mfr.id,
        deliveryLocation: "뉴앤뉴",
      },
    });
    await prisma.receipt.create({
      data: {
        receiptCode: "REC-TRACE-1",
        poLineId: matPoLine.id,
        arrivedDate: "2026-12-09",
        receiptDate: "2026-12-10",
        quantity: 1000,
        status: "CONFIRMED",
        registeredBy: "qa-auditor",
      },
    });
    const stmt = await prisma.vendorStatement.create({
      data: {
        yearMonth: "2026-12",
        vendorId: vendor.id,
        vendorNameRaw: vendor.name,
      },
    });
    const stmtLine = await prisma.statementLine.create({
      data: {
        statementId: stmt.id,
        yearMonth: "2026-12",
        vendorId: vendor.id,
        vendorNameRaw: vendor.name,
        rawItemName: mat.name,
        billedQty: 600,
        billedUnitPrice: 100,
        billedSupplyAmount: 60_000n,
        billedVatAmount: 6_000n,
        billedTotalAmount: 66_000n,
      },
    });
    await prisma.allocation.create({
      data: {
        yearMonth: "2026-12",
        statementLineId: stmtLine.id,
        poLineId: matPoLine.id,
        statementQty: 600,
        poUnitQty: 600,
        billedPoUnitPrice: 100,
        allocatedSupplyAmount: 60_000n,
        status: "CONFIRMED",
        decidedBy: "qa-auditor",
      },
    });

    // 완제품 창고 실재고 800 EA + 이후 창고이동 200 EA
    await prisma.stockSnapshotImport.create({
      data: {
        fileSha256: "sha-stock-trace-800",
        asOf: new Date("2026-12-20T00:00:00.000Z"),
        importedBy: "qa-auditor",
        rows: {
          create: [
            {
              warehouseCode: "W-NN",
              itemCode: fg.ecountCode!,
              qty: 800,
              usable: true,
            },
          ],
        },
      },
    });
    await prisma.warehouseTransfer.create({
      data: {
        transferNo: "TR-FG-200",
        fromWarehouseCode: "W-SJ",
        toWarehouseCode: "W-NN",
        manufacturerId: mfr.id,
        materialItemCode: fg.ecountCode!,
        qty: 200,
        transferDate: new Date("2026-12-22T00:00:00.000Z"),
        status: "COMPLETED",
        createdBy: "qa-auditor",
      },
    });

    // 생산완료 600 EA + LOT + COA 증빙 + PASS 출하 판정
    const lot = await prisma.lot.create({
      data: {
        manufacturerCode: "NN",
        itemCode: fg.ecountCode!,
        rawLotNo: "LOT-TRACE-600",
        normalizedLotNo: "LOTTRACE600",
        createdBy: "qa-auditor",
      },
    });
    await prisma.productionCompletion.create({
      data: {
        poLineId: prodLine.id,
        seq: 1,
        qty: 600,
        cumulativeQty: 600,
        completedOn: new Date("2026-12-18T00:00:00.000Z"),
        lotNo: lot.rawLotNo,
        lotId: lot.id,
        sourceKey: "COMP-TRACE-600",
        enteredBy: "qa-auditor",
      },
    });
    await prisma.lotEvidence.create({
      data: {
        lotId: lot.id,
        evidenceType: "COA",
        fileName: "coa-lot-trace-600.pdf",
        fileSha256: "sha-coa-600",
        uploadedBy: "qa-auditor",
      },
    });
    await prisma.releaseDecision.create({
      data: {
        lotId: lot.id,
        decision: "PASS",
        reason: "COA 적합 확인",
        decidedBy: "qa-auditor",
        decidedByName: "품질담당자",
        evidenceCount: 1,
      },
    });

    // 1) 미귀속 입고 350 쿼리 시 전망 숨김 확인
    const hiddenRes = await getLineTraceRoute(
      new Request(
        `http://localhost/api/m7/production-lines/${prodLine.id}/trace?unattributedReceiptQty=350`,
        { headers: authHeaders() }
      ),
      { params: Promise.resolve({ id: prodLine.id }) }
    );
    expect(hiddenRes.status).toBe(200);
    const hiddenTrace = await hiddenRes.json();
    expect(hiddenTrace.forecast.forecastHidden).toBe(true);
    expect(hiddenTrace.forecast.projectedStockQty).toBeNull();
    expect(hiddenTrace.forecast.warehouseOnHandQty).toBe(800);

    // 2) 입고 350 귀속 확인 시 전망 1,450 + 전체 이력 재구성 확인
    const attrRes = await getLineTraceRoute(
      new Request(
        `http://localhost/api/m7/production-lines/${prodLine.id}/trace?attributedReceiptQty=350&unattributedReceiptQty=0&directShippedQty=0`,
        { headers: authHeaders() }
      ),
      { params: Promise.resolve({ id: prodLine.id }) }
    );
    expect(attrRes.status).toBe(200);
    const trace = await attrRes.json();
    expect(trace.forecast).toMatchObject({
      orderedQty: 1000,
      effectiveCompletedQty: 600,
      remainingProductionQty: 400,
      completedUnreceivedQty: 250,
      warehouseOnHandQty: 800,
      forecastHidden: false,
      projectedStockQty: 1450,
    });
    expect(trace.customerOrders.attributionStatus).toBe("FULLY_ATTRIBUTED");
    expect(trace.customerOrders.attributedLines[0].document.downloadUrl).toBe(
      `/api/m7/intake-documents/${doc.id}/download`
    );
    expect(trace.customerOrders.attributedLines[0].editLogs).toHaveLength(1);
    expect(trace.bomAndRequirements.lines).toHaveLength(1);
    expect(trace.materialProcurementAndSettlement).toHaveLength(1);
    expect(trace.materialProcurementAndSettlement[0]).toMatchObject({
      orderedQty: 1000,
      receivedNetQty: 1000,
      settlement: {
        state: "PARTIAL_SETTLED",
        settledQty: 600,
        settledSupplyAmount: "60000",
      },
    });
    expect(
      trace.productionLotsAndShipments.completions[0].lot.releaseDecisions[0].status
    ).toBe("PASS");
  });
});
