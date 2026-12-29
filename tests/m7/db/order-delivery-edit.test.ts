import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";

// @/lib/prisma가 업무 DB에 연결되기 전에 임시 스키마로 바꿉니다.
const temp = await vi.hoisted(async () => (await import("../../support/temp-schema")).createTempSchema("m7_delivery"));

const FG1 = "FG-A";
const FG2 = "FG-B";
const DUE = "2099-03-31";

describe.skipIf(!temp)("접수 주문 납기·납품처 수정 (ADR-007 · docs/specs/m7-order-delivery-edit.md)", () => {
  let db: typeof import("@/lib/prisma")["prisma"];
  let cookie: string;
  let mfrId: string;
  let delivery: typeof import("@/app/api/m7/customer-orders/[id]/delivery/route");
  let convertRoute: typeof import("@/app/api/m7/customer-orders/[id]/convert/route");
  let patchRoute: typeof import("@/app/api/m7/customer-orders/[id]/route");
  let adoptRoute: typeof import("@/app/api/m7/mrp/adopt/route");
  let seq = 0;

  const req = (body: unknown, method = "POST") =>
    new Request("http://localhost/x", { method, headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const convert = (id: string) => convertRoute.POST(req({ manufacturerId: mfrId }), ctx(id));
  const edit = async (id: string, body: Record<string, unknown>) => {
    const res = await delivery.POST(req({ reason: "고객 전화 요청", ...body }), ctx(id));
    return { status: res.status, json: await res.json() };
  };
  const day = (d: Date) => d.toISOString().slice(0, 10);

  async function makeOrder(dueDate = DUE) {
    const orderNo = `DLV-${++seq}`;
    const lines = [[1, FG1, 100], [2, FG2, 50]] as const;
    return db.customerOrder.create({
      data: {
        orderNo, normalizedOrderNo: orderNo, customerKey: "BIZ:1", customerName: "고객", dueDate: new Date(dueDate), dueDateRaw: "3월말",
        deliveryLocation: "1창고", fileSha256: `sha-${orderNo}`, parsedSnapshot: { orderNo, dueDate, deliveryLocation: "1창고" }, receivedBy: "t",
        lines: { create: lines.map(([lineNo, code, ea]) => ({ lineNo, rawName: code, eaQty: ea, finishedItemCode: code, matched: true })) },
      },
      include: { lines: { orderBy: { lineNo: "asc" } } },
    });
  }
  async function converted(dueDate = DUE) {
    const order = await makeOrder(dueDate);
    const res = await convert(order.id);
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
    return order;
  }
  const orderOf = (id: string) => db.customerOrder.findUniqueOrThrow({
    where: { id }, include: { editLogs: true, lines: { orderBy: { lineNo: "asc" } }, productionOrder: { include: { lines: { orderBy: { lineNo: "asc" } } } } },
  });
  async function latestMrp() {
    const run = await db.mrpRun.findFirstOrThrow({ orderBy: [{ runAt: "desc" }, { id: "desc" }], include: { lines: { where: { materialItemId: "MAT" } } } });
    return { id: run.id, line: run.lines[0] };
  }
  async function change(orderId: string, status: "NEEDS_CHANGE_CONFIRM" | "NEEDS_BODY_REVIEW" | "NEEDS_PRODUCTION_ADJUST") {
    return db.orderIntakeQueueItem.create({ data: { sourceType: "MAIL_BODY", status, linkedCustomerOrderId: orderId, createdBy: "t" } });
  }
  /** 남은 생산을 모두 취소하고 발주를 지워 다음 검사가 섞이지 않게 합니다. */
  async function clearDemand() {
    await db.productionOrderLine.updateMany({ where: { status: { in: ["CONFIRMED", "IN_PRODUCTION", "DRAFT"] } }, data: { status: "CANCELLED" } });
    await db.purchaseOrder.updateMany({ data: { status: "CANCELLED" } });
  }

  beforeAll(async () => {
    ({ prisma: db } = await import("@/lib/prisma"));
    [delivery, convertRoute, patchRoute, adoptRoute] = await Promise.all([
      import("@/app/api/m7/customer-orders/[id]/delivery/route"), import("@/app/api/m7/customer-orders/[id]/convert/route"),
      import("@/app/api/m7/customer-orders/[id]/route"), import("@/app/api/m7/mrp/adopt/route"),
    ]);
    vi.stubEnv("M7_USERS", "dlv-tester:test-only:MASTER");
    cookie = `${M7_SESSION_COOKIE}=${createM7SessionToken("dlv-tester", "MASTER")}`;
    mfrId = (await db.manufacturer.create({ data: { code: "DIA", name: "다이아", kind: "CONTRACT", ecountWarehouseCode: "W-DIA", active: true } })).id;
    await db.supplyRuleSet.create({ data: { manufacturerId: mfrId, versionNo: 1, status: "EFFECTIVE", effectiveAt: new Date("2026-01-01"), defaultType: "WT_CONSIGNED", sourceDoc: "t", createdBy: "t" } });
    const vendor = await db.vendor.create({ data: { name: "부자재상사", businessRegNo: "000-00-00000", businessRegNoDigits: "0000000000", ecountVendorCode: "V-1" } });
    await db.item.createMany({ data: [
      { ecountCode: FG1, name: "제품A", kind: "FINISHED", unit: "EA" }, { ecountCode: FG2, name: "제품B", kind: "FINISHED", unit: "EA" },
      { ecountCode: "MAT", name: "용기", kind: "MATERIAL", unit: "EA", stockUnit: "EA", vendorId: vendor.id, defaultUnitPrice: 10 },
    ] });
    const batch = await db.bomUploadBatch.create({ data: { fileName: "b", fileSha256: "dlv", fileBlobKey: "b", templateVersion: "v2", header: [], status: "VALIDATED", uploadedBy: "t" } });
    for (const code of [FG1, FG2]) {
      const v = await db.bomVersion.create({ data: {
        finishedItemId: code, versionNo: 1, status: "DRAFT", baseQty: 100, contentHash: code, sourceDoc: "t", batchId: batch.id, createdBy: "t",
        lines: { create: { lineNo: "1", stage: "PRIMARY", materialItemId: "MAT", qtyPerBase: "100", unit: "EA" } },
      } });
      await db.bomVersion.update({ where: { id: v.id }, data: { status: "EFFECTIVE", effectiveAt: new Date("2026-01-01") } });
    }
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.$disconnect();
    await temp?.drop();
  });

  it("FF-DLV-1: 전환 전 수정은 주문과 이력만 바꾸고, 전환하면 새 납기를 쓴다", async () => {
    const order = await makeOrder();
    expect(await edit(order.id, { dueDate: "2099-04-30", deliveryLocation: " 2창고 " })).toMatchObject({ status: 200, json: { dueDate: "2099-04-30", deliveryLocation: "2창고", mrpRunId: null } });
    const after = await orderOf(order.id);
    expect(after.parsedSnapshot).toEqual(order.parsedSnapshot);
    expect(after.dueDateRaw).toBeNull();
    expect(after.editLogs.map((l) => [l.field, l.beforeValue, l.afterValue, l.reason, l.editedBy]).sort()).toEqual([
      ["deliveryLocation", "1창고", "2창고", "고객 전화 요청", "dlv-tester"],
      ["dueDate", DUE, "2099-04-30", "고객 전화 요청", "dlv-tester"],
    ]);
    expect((await convert(order.id)).status).toBe(201);
    expect((await orderOf(order.id)).productionOrder!.lines.map((l) => day(l.dueDate))).toEqual(["2099-04-30", "2099-04-30"]);
    await clearDemand();
  });

  it("FF-DLV-2: 잘못된 요청은 거절하고 아무것도 바꾸지 않는다", async () => {
    const order = await makeOrder();
    for (const [body, code] of [
      [{ dueDate: "2099-04-30", reason: "  " }, "REASON_REQUIRED"], [{ dueDate: "2099-02-30" }, "INVALID_DATE"], [{ dueDate: "" }, "INVALID_DATE"],
      [{ dueDate: "2020-01-01" }, "DUE_DATE_PAST"], [{ dueDate: DUE, deliveryLocation: "1창고 " }, "NO_CHANGE"], [{}, "NO_CHANGE"],
    ] as const) {
      expect(await edit(order.id, body), code).toMatchObject({ status: 400, json: { code } });
    }
    expect(await edit("없는주문", { dueDate: "2099-04-30" })).toMatchObject({ status: 404 });
    expect((await delivery.POST(new Request("http://localhost/x", { method: "POST", body: "{}" }), ctx(order.id))).status).toBe(401);
    expect(day((await orderOf(order.id)).dueDate)).toBe(DUE);
    await db.customerOrder.update({ where: { id: order.id }, data: { status: "CANCELLED" } });
    expect(await edit(order.id, { dueDate: "2099-04-30" })).toMatchObject({ status: 409, json: { code: "ORDER_CANCELLED" } });
    expect((await orderOf(order.id)).editLogs).toEqual([]);
  });

  it("FF-DLV-3: 미처리 변경 요청이 있으면 막고, 생산발주 조정 필요 상태에서는 허용한다", async () => {
    for (const status of ["NEEDS_CHANGE_CONFIRM", "NEEDS_BODY_REVIEW"] as const) {
      const order = await makeOrder();
      await change(order.id, status);
      expect(await edit(order.id, { dueDate: "2099-04-30" })).toMatchObject({ status: 409, json: { code: "PENDING_ORDER_CHANGE" } });
      expect(day((await orderOf(order.id)).dueDate)).toBe(DUE);
    }
    const order = await converted();
    await change(order.id, "NEEDS_PRODUCTION_ADJUST");
    expect((await edit(order.id, { dueDate: "2099-04-30" })).status).toBe(200);
    await clearDemand();
  });

  it("FF-DLV-4: 전환 후에는 완료되지 않은 라인만 바꾸고 MRP 필요일이 따라간다", async () => {
    const order = await converted();
    const before = await latestMrp();
    expect(day(before.line.needDate!)).toBe("2099-03-24");
    const [done, open] = (await orderOf(order.id)).productionOrder!.lines;
    await db.productionOrderLine.update({ where: { id: done.id }, data: { status: "COMPLETED" } });

    const res = await edit(order.id, { dueDate: "2099-05-31" });
    expect(res).toMatchObject({ status: 200, json: { updatedLineCount: 1, skippedLineCount: 1, needDate: "2099-05-24", latePurchases: [] } });
    const after = await orderOf(order.id);
    expect(day(after.dueDate)).toBe("2099-05-31");
    expect(after.productionOrder!.lines.map((l) => [l.orderQty, day(l.dueDate)])).toEqual([[100, DUE], [50, "2099-05-31"]]);
    const mrp = await latestMrp();
    expect(mrp.id).toBe(res.json.mrpRunId);
    expect([day(mrp.line.needDate!), Number(mrp.line.suggestedQty)]).toEqual(["2099-05-24", 50]);

    await db.productionOrderLine.update({ where: { id: open.id }, data: { status: "CLOSED_SHORT" } });
    expect(await edit(order.id, { dueDate: "2099-06-30" })).toMatchObject({ status: 409, json: { code: "PRODUCTION_FINISHED" } });
    expect(day((await orderOf(order.id)).dueDate)).toBe("2099-05-31");
    await clearDemand();
  });

  it("FF-DLV-5: 납기를 앞당겨도 이미 낸 발주를 다시 권고하지 않고, 늦는 발주를 알려 준다", async () => {
    const order = await converted();
    const first = await latestMrp();
    expect(Number(first.line.suggestedQty)).toBe(150);
    const adopted = await adoptRoute.POST(req({ mrpRunLineIds: [first.line.id], orderDate: "2099-01-02" }));
    expect(adopted.status, JSON.stringify(await adopted.clone().json())).toBe(200);
    const poNumber = (await adopted.json()).orders[0].poNumber;

    const res = await edit(order.id, { dueDate: "2099-02-28" });
    expect(res.json).toMatchObject({ needDate: "2099-02-21", latePurchases: [
      { poNumber, vendorName: "부자재상사", materialItemCode: "MAT", materialItemName: "용기", openQty: "150", unit: "EA", requestedDeliveryDate: "2099-03-24" },
    ] });
    expect(res.json.latePurchases).toHaveLength(1);
    expect(Number((await latestMrp()).line.suggestedQty)).toBe(0);
    const po = await db.purchaseOrder.findUniqueOrThrow({ where: { poNumber } });
    expect(po.requestedDeliveryDate).toBe("2099-03-24");

    // 발주 뒤에 확정된 급한 주문은 그 발주로 채워진 것으로 보지 않는다
    await converted("2099-01-31");
    const later = await latestMrp();
    expect([Number(later.line.suggestedQty), day(later.line.needDate!)]).toEqual([150, "2099-01-24"]);

    // 다시 늦춰도 권고가 생기지 않고, 늦는 발주도 없다
    const back = await edit(order.id, { dueDate: "2099-04-30" });
    expect(back.json.latePurchases).toEqual([]);
    expect(Number((await latestMrp()).line.suggestedQty)).toBe(150);
    await clearDemand();
  });

  it("FF-DLV-5: 발주 뒤에 확정된 주문의 납기를 앞당기면 그 필요일로 새로 권고한다", async () => {
    await converted();
    const first = await latestMrp();
    expect((await adoptRoute.POST(req({ mrpRunLineIds: [first.line.id], orderDate: "2099-01-02" }))).status).toBe(200);
    const late = await converted("2099-06-30");
    await edit(late.id, { dueDate: "2099-02-28" });
    const mrp = await latestMrp();
    expect([Number(mrp.line.suggestedQty), day(mrp.line.needDate!)]).toEqual([150, "2099-02-21"]);
    await clearDemand();
  });

  it("FF-DLV-6: 전환 후 납품처만 바꾸면 MRP를 다시 실행하지 않는다", async () => {
    const order = await converted();
    const runs = await db.mrpRun.count();
    expect(await edit(order.id, { deliveryLocation: "" })).toMatchObject({ status: 200, json: { deliveryLocation: null, mrpRunId: null } });
    expect(await db.mrpRun.count()).toBe(runs);
    await db.productionOrderLine.updateMany({ data: { status: "COMPLETED" } });
    expect((await edit(order.id, { deliveryLocation: "3창고" })).status).toBe(200);
  });

  it("FF-DLV-7: MRP 재계산이 실패하면 납기도 바뀌지 않는다", async () => {
    const order = await converted();
    await db.$executeRawUnsafe(`ALTER TABLE "MrpRun" ADD CONSTRAINT "dlv_fail" CHECK (false) NOT VALID`);
    try {
      expect((await edit(order.id, { dueDate: "2099-06-30" })).status).toBeGreaterThanOrEqual(400);
    } finally {
      await db.$executeRawUnsafe(`ALTER TABLE "MrpRun" DROP CONSTRAINT "dlv_fail"`);
    }
    const after = await orderOf(order.id);
    expect([day(after.dueDate), ...after.productionOrder!.lines.map((l) => day(l.dueDate)), after.editLogs.length]).toEqual([DUE, DUE, DUE, 0]);
    await clearDemand();
  });

  it("FF-DLV-8: 품목 수정이나 납기 수정이 전환과 겹쳐도 주문과 생산발주가 어긋나지 않는다", async () => {
    for (let i = 0; i < 6; i++) {
      const order = await makeOrder();
      const [conv] = await Promise.all([
        convert(order.id),
        i % 2 ? patchRoute.PATCH(req({ lines: [{ id: order.lines[0].id, eaQty: 777 }] }, "PATCH"), ctx(order.id)) : edit(order.id, { dueDate: "2099-07-31" }),
      ]);
      const after = await orderOf(order.id);
      if (after.status === "CONVERTED") {
        expect(after.productionOrder!.lines.map((l) => [l.orderQty, day(l.dueDate)])).toEqual(after.lines.map((l) => [l.eaQty, day(after.dueDate)]));
      } else {
        expect(conv.status).toBe(409);
      }
    }
    await clearDemand();
  });

  it("FF-DLV-8: 품목 수정이 잠금을 기다리는 동안 전환되면 거절한다", async () => {
    const order = await makeOrder();
    let patch!: Promise<Response>;
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${order.id} FOR UPDATE`;
      patch = patchRoute.PATCH(req({ lines: [{ id: order.lines[0].id, eaQty: 777 }] }, "PATCH"), ctx(order.id));
      await new Promise((r) => setTimeout(r, 400));
      await tx.customerOrder.update({ where: { id: order.id }, data: { status: "CONVERTED" } });
    });
    expect((await patch).status).toBe(409);
    expect((await orderOf(order.id)).lines[0].eaQty).toBe(100);
  });
});
