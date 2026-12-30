import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";

const temp = await vi.hoisted(async () => {
  process.env.M7_SESSION_SECRET =
    "test-secret-for-fix-monthly-dup-and-recall-guards-32-chars";
  process.env.M7_USERS = "qa-guard:test-password-1234:MASTER";
  const { createTempSchema } = await import("./support/temp-schema");
  const t = await createTempSchema("fix_dup_recall");
  if (!t) throw new Error("테스트용 임시 스키마 생성에 실패했습니다.");
  process.env.DATABASE_URL = t.url;
  return t;
});

const { prisma } = await import("@/lib/prisma");
const { createM7SessionToken, M7_SESSION_COOKIE } = await import(
  "@/lib/m7-session"
);
const monthlyRoute = await import("@/app/api/m7/monthly-orders/route");
const actualRecallsRoute = await import("@/app/api/m7/actual-recalls/route");
const recallReceiptsRoute = await import(
  "@/app/api/m7/actual-recalls/[id]/receipts/route"
);

function authHeaders(extra: Record<string, string> = {}) {
  const token = createM7SessionToken("qa-guard", "MASTER");
  return {
    cookie: `${M7_SESSION_COOKIE}=${token}`,
    ...extra,
  };
}

async function buildDecLedger(qty: number): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const detail = wb.addWorksheet("수주대장");
  for (let i = 1; i < 6; i++) detail.addRow([]);
  detail.addRow([
    "출고예정일",
    "출고일",
    "제조소",
    "지역",
    "업체",
    "품목코드",
    "제품명",
    "수량",
    "월 지정",
    "집계 제외",
    "원본 위치",
    "확인 항목",
  ]);
  detail.addRow([
    "2026-12-20",
    null,
    "NN",
    "국내",
    "노블스",
    "FG-DUP-01",
    "인클리어 10개입",
    qty,
    "2026-12",
    null,
    "12월시트 7행",
    null,
  ]);
  const months = wb.addWorksheet("월관리");
  for (let i = 1; i < 4; i++) months.addRow([]);
  months.addRow(["월", "원본 파일 행 합계"]);
  months.addRow(["2026-12", qty]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

afterAll(async () => {
  await prisma.$disconnect();
  await temp.drop();
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "MonthlyOrderShipment",
      "MonthlyOrderClose",
      "MonthlyOrderEvent",
      "MonthlyOrderSource",
      "MonthlyOrderRow",
      "ActualRecallReceipt",
      "ActualRecallEvent",
      "ActualRecallScopeChange",
      "ActualRecallCustomer",
      "ActualRecallCase",
      "QualityIncidentEvent",
      "UnreleasedShipmentIncident",
      "ShipmentLine",
      "ShipmentReportBatch",
      "Lot",
      "CustomerOrderLine",
      "CustomerOrder"
    RESTART IDENTITY CASCADE
  `);
});

describe("이슈 5: 수주대장 수입 시 기존 주문과 이중 집계 경고 및 월마감 차단", () => {
  it("같은 월에 기존 접수 주문(order:*)과 동일 업체·품목의 수주대장(ledger:*)이 겹치면 미리보기·조회에 중복 경고를 표시하고, 정리 전 월마감을 409 DUPLICATE_REVIEW_REQUIRED로 차단한다", async () => {
    const order = await prisma.customerOrder.create({
      data: {
        orderNo: "ORD-DUP-202612",
        normalizedOrderNo: "ORD-DUP-202612",
        customerKey: "CUST-NOVELS",
        customerName: "(주)노블스",
        dueDate: new Date("2026-12-25T00:00:00.000Z"),
        fileSha256: "sha-ord-dup-1",
        status: "RECEIVED",
        receivedBy: "qa-guard",
        lines: {
          create: [
            {
              lineNo: 1,
              rawName: "인클리어 10개입",
              eaQty: 100,
              finishedItemCode: "FG-DUP-01",
              matched: true,
            },
          ],
        },
      },
      include: { lines: true },
    });
    const orderRowId = `order:${order.lines[0].id}`;

    // 기존 주문을 2026-12로 배정
    const schedRes = await monthlyRoute.POST(
      new Request("http://localhost:3001/api/m7/monthly-orders", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          action: "schedule",
          rowId: orderRowId,
          plannedDate: "2026-12-20",
          designatedMonth: "2026-12",
          reason: "12월 출고 예정 배정",
        }),
      })
    );
    expect(schedRes.status).toBe(200);

    // 1) 수주대장 미리보기 → potentialDuplicates 1건 경고 포함
    const ledgerBytes = await buildDecLedger(100);
    const fdPrev = new FormData();
    fdPrev.set("month", "2026-12");
    fdPrev.set(
      "file",
      new File([new Uint8Array(ledgerBytes)], "dec-ledger.xlsx")
    );
    const prevRes = await monthlyRoute.POST(
      new Request("http://localhost:3001/api/m7/monthly-orders", {
        method: "POST",
        headers: authHeaders(),
        body: fdPrev,
      })
    );
    expect(prevRes.status).toBe(200);
    const prevJson = await prevRes.json();
    expect(prevJson.potentialDuplicates).toHaveLength(1);
    expect(prevJson.potentialDuplicates[0]).toMatchObject({
      item: "FG-DUP-01",
      orderNo: "ORD-DUP-202612",
    });

    // 2) 수주대장 반영
    const fdImp = new FormData();
    fdImp.set("month", "2026-12");
    fdImp.set("action", "import");
    fdImp.set("previewToken", prevJson.previewToken);
    fdImp.set(
      "file",
      new File([new Uint8Array(ledgerBytes)], "dec-ledger.xlsx")
    );
    const impRes = await monthlyRoute.POST(
      new Request("http://localhost:3001/api/m7/monthly-orders", {
        method: "POST",
        headers: authHeaders(),
        body: fdImp,
      })
    );
    expect(impRes.status).toBe(200);

    // 3) 조회에서도 potentialDuplicates 1건 노출
    const viewRes = await monthlyRoute.GET(
      new Request("http://localhost:3001/api/m7/monthly-orders?month=2026-12", {
        headers: authHeaders(),
      })
    );
    expect(viewRes.status).toBe(200);
    const viewJson = await viewRes.json();
    expect(viewJson.potentialDuplicates).toHaveLength(1);

    // 4) 중복 미해소 상태에서 월마감 시도 → 409 DUPLICATE_REVIEW_REQUIRED 차단!
    const closeBlocked = await monthlyRoute.POST(
      new Request("http://localhost:3001/api/m7/monthly-orders", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          action: "close",
          month: "2026-12",
          reason: "12월 마감 시도",
        }),
      })
    );
    expect(closeBlocked.status).toBe(409);
    const blockedJson = await closeBlocked.json();
    expect(blockedJson.code).toBe("DUPLICATE_REVIEW_REQUIRED");

    // 5) 중복 제외로 정리 후 월마감 성공
    const ledgerRowId = prevJson.rows[0].id as string;
    const dupRes = await monthlyRoute.POST(
      new Request("http://localhost:3001/api/m7/monthly-orders", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          action: "duplicate",
          rowId: orderRowId,
          target: ledgerRowId,
          reason: "수주대장 반영분과 동일 주문",
        }),
      })
    );
    expect(dupRes.status).toBe(200);

    const closeOk = await monthlyRoute.POST(
      new Request("http://localhost:3001/api/m7/monthly-orders", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          action: "close",
          month: "2026-12",
          reason: "중복 정리 후 12월 마감",
        }),
      })
    );
    expect(closeOk.status).toBe(200);
  });
});

describe("이슈 4: 실제 회수 대상 0곳 개시 차단 및 출하량 초과 입고 검증", () => {
  it("기준일이 최초 출하일보다 빨라 대상이 0곳이면 409 NO_RECALL_TARGETS로 차단하고, 10개 출하 건에 15개 입고는 사유 없으면 409 OVER_RECEIPT_QTY, 사유 있으면 예외 입고로 기록한다", async () => {
    const lot = await prisma.lot.create({
      data: {
        manufacturerCode: "NN",
        itemCode: "FG-RC-01",
        rawLotNo: "LOT-RC-001",
        normalizedLotNo: "LOTRC001",
        createdBy: "qa-guard",
      },
    });
    const batch = await prisma.shipmentReportBatch.create({
      data: {
        fileName: "ship-rc.xlsx",
        fileSha256: "sha-ship-rc-1",
        manufacturerCode: "NN",
        uploadedBy: "qa-guard",
      },
    });
    const shipLine = await prisma.shipmentLine.create({
      data: {
        batchId: batch.id,
        lineNo: 1,
        sourceKey: "SRC-RC-1",
        shipDate: new Date("2026-12-10T00:00:00.000Z"),
        customerCode: "CUST-A",
        customerName: "고객사A",
        rawItemName: "인클리어",
        ecountItemCode: "FG-RC-01",
        matched: true,
        qty: 10,
        unit: "EA",
        lotNo: lot.rawLotNo,
        lotId: lot.id,
        warehouseCode: "W-NN",
      },
    });
    const incident = await prisma.unreleasedShipmentIncident.create({
      data: {
        incidentCode: "INC-RC-001",
        shipmentLineId: shipLine.id,
        lotId: lot.id,
        lotNoRaw: lot.rawLotNo,
        manufacturerCode: "NN",
        itemCode: "FG-RC-01",
        customerName: "고객사A",
        qty: 10,
        shipDate: new Date("2026-12-10T00:00:00.000Z"),
      },
    });

    // 1) 기준일(12-01) < 출하일(12-10) → 대상 0곳 회수 개시 차단(409 NO_RECALL_TARGETS)
    const zeroTargetRes = await actualRecallsRoute.POST(
      new Request("http://localhost:3001/api/m7/actual-recalls", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          incidentId: incident.id,
          lotId: lot.id,
          initiatedOn: "2026-12-15",
          scopeAsOfDate: "2026-12-01",
          initiationReason: "품질 이상 회수 개시",
        }),
      })
    );
    expect(zeroTargetRes.status).toBe(409);
    const zeroJson = await zeroTargetRes.json();
    expect(zeroJson.code).toBe("NO_RECALL_TARGETS");
    expect(zeroJson.message).toContain("2026-12-10");

    // 2) 기준일(12-15) >= 출하일(12-10) → 정상 개시 (대상 1곳, 10 EA)
    const startRes = await actualRecallsRoute.POST(
      new Request("http://localhost:3001/api/m7/actual-recalls", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          incidentId: incident.id,
          lotId: lot.id,
          initiatedOn: "2026-12-15",
          scopeAsOfDate: "2026-12-15",
          initiationReason: "품질 이상 회수 개시",
        }),
      })
    );
    expect(startRes.status).toBe(201);
    const { recallCase } = await startRes.json();
    const customerTargetId = recallCase.customers[0].id as string;

    // 3) 10개 출하 건에 사유 없이 15개 입고 → 409 OVER_RECEIPT_QTY 차단!
    const overBlocked = await recallReceiptsRoute.POST(
      new Request(
        `http://localhost:3001/api/m7/actual-recalls/${recallCase.id}/receipts`,
        {
          method: "POST",
          headers: authHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            customerTargetId,
            receivedOn: "2026-12-16",
            qty: 15,
            unit: "EA",
            warehouseName: "세종창고",
          }),
        }
      ),
      { params: Promise.resolve({ id: recallCase.id }) }
    );
    expect(overBlocked.status).toBe(409);
    const overJson = await overBlocked.json();
    expect(overJson.code).toBe("OVER_RECEIPT_QTY");

    // 4) 초과 사유(overReceiptReason) 명시 시 예외 입고(isException=true)로만 허용
    const overAllowed = await recallReceiptsRoute.POST(
      new Request(
        `http://localhost:3001/api/m7/actual-recalls/${recallCase.id}/receipts`,
        {
          method: "POST",
          headers: authHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            customerTargetId,
            receivedOn: "2026-12-16",
            qty: 15,
            unit: "EA",
            warehouseName: "세종창고",
            overReceiptReason: "고객사 타 LOT 5개 오혼입 반품 확인",
          }),
        }
      ),
      { params: Promise.resolve({ id: recallCase.id }) }
    );
    expect(overAllowed.status).toBe(201);
    const allowedJson = await overAllowed.json();
    expect(allowedJson.receipt.isException).toBe(true);
  });
});

describe("이슈 3: 실제 회수 화면(Wp09Phase2Workbench) 대상량 확정 · 범위 변경 · 종결 UI 연결", () => {
  it("Wp09Phase2Workbench.tsx가 고객 대상량 확정(/customers/), 범위 변경(/scope-changes), 회수 종결(/close) API를 호출한다", () => {
    const src = readFileSync(
      join(process.cwd(), "src/components/quality/Wp09Phase2Workbench.tsx"),
      "utf8"
    );
    expect(src).toContain("/customers/");
    expect(src).toContain("confirmedTargetQty");
    expect(src).toContain("/scope-changes");
    expect(src).toContain("/close");
    expect(src).toContain("unrecoveredDisposition");
  });
});
