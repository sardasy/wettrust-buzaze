import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";
import type { ParsedOrderSnapshot } from "@/modules/m7/order-intake";

const baseUrl = process.env.DATABASE_URL;
const schema = `m7_change_${process.pid}`;
const SIX = "MKRIA00601A0";
const TWELVE = "MKRIA01201A0";

function snap(orderNo: string, ea6: number | null, ea12: number | null, over: Partial<ParsedOrderSnapshot> = {}): ParsedOrderSnapshot {
  const line = (lineNo: number, spec: string, code: string, per: number, ea: number | null) => ({
    lineNo, rawName: "인클리어 VA", spec, pcs: ea === null ? null : ea * per, ea, ct: null,
    needsQtyReview: ea === null, qtyWarning: null, finishedItemCode: code, matched: true, matchReason: "정확 일치",
  });
  return {
    orderNo, customerName: "변경고객", businessNo: "111-22-33333", orderDate: "2026-12-28", dueDate: "2027-02-05",
    deliveryLocation: "창고", note: "", lines: [line(1, "6pcs", SIX, 6, ea6), line(2, "12pcs", TWELVE, 12, ea12)], ...over,
  };
}

describe.skipIf(!baseUrl)("발주 변경·취소 적용 (ADR-003 · docs/specs/m7-order-change-apply.md)", () => {
  let db: PrismaClient;
  let admin: pg.Client;
  let cookie: string;
  let mfrId: string;
  let convertRoute: typeof import("@/app/api/m7/customer-orders/[id]/convert/route");
  let resolveRoute: typeof import("@/app/api/m7/intake-queue/[id]/resolve/route");
  let acceptRoute: typeof import("@/app/api/m7/intake-queue/[id]/accept/route");
  let service: typeof import("@/modules/m7/order-intake/infra/service");
  let seq = 0;

  const post = (body: unknown) =>
    new Request("http://localhost/x", { method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const convert = (id: string) => convertRoute.POST(post({ manufacturerId: mfrId }), ctx(id));
  const resolve = (id: string, body: Record<string, unknown>) => resolveRoute.POST(post({ reason: "테스트", ...body }), ctx(id));

  async function makeOrder(orderNo: string, original: ParsedOrderSnapshot) {
    return db.customerOrder.create({
      data: {
        orderNo, normalizedOrderNo: orderNo.toUpperCase(), customerKey: "BIZ:1112233333", customerName: "변경고객",
        businessNo: "111-22-33333", orderDate: new Date("2026-12-28T00:00:00Z"), dueDate: new Date(`${original.dueDate}T00:00:00Z`),
        deliveryLocation: original.deliveryLocation, fileSha256: `sha-${orderNo}`, parsedSnapshot: original as never, receivedBy: "chg-tester",
        lines: { create: original.lines.map((l) => ({
          lineNo: l.lineNo, rawName: l.rawName, spec: l.spec, pcsQty: l.pcs, eaQty: l.ea, ctQty: l.ct,
          needsQtyReview: l.needsQtyReview, finishedItemCode: l.finishedItemCode, matched: true,
        })) },
      },
      include: { lines: { orderBy: { lineNo: "asc" } } },
    });
  }
  async function makeChange(orderId: string | null, incoming: ParsedOrderSnapshot | null, over: Record<string, unknown> = {}) {
    seq += 1;
    return db.orderIntakeQueueItem.create({
      data: {
        sourceType: incoming ? "MAIL_PDF" : "MAIL_BODY", mailSubject: "변경 요청", mailBody: incoming ? null : "취소 부탁드립니다",
        status: incoming ? "NEEDS_CHANGE_CONFIRM" : "NEEDS_BODY_REVIEW", orderNo: incoming?.orderNo ?? null,
        parsedSnapshot: (incoming ?? undefined) as never, linkedCustomerOrderId: orderId, createdBy: "chg-tester",
        receivedAt: new Date(Date.UTC(2026, 11, 28, 0, 0, seq)), ...over,
      },
    });
  }
  const linesOf = (id: string) => db.customerOrderLine.findMany({ where: { customerOrderId: id }, orderBy: { lineNo: "asc" } });
  const poOf = (orderNo: string) => db.productionOrder.findUnique({ where: { orderNo }, include: { lines: { orderBy: { lineNo: "asc" } } } });
  const queue = (id: string) => db.orderIntakeQueueItem.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    const url = new URL(baseUrl!);
    url.searchParams.set("schema", schema);
    admin = new pg.Client({ connectionString: baseUrl });
    await admin.connect();
    execFileSync(process.execPath, [join(process.cwd(), "node_modules/prisma/build/index.js"), "db", "push", "--skip-generate"], {
      env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe",
    });
    await admin.query(`SET search_path TO "${schema}"`);
    await admin.query(readFileSync(join(process.cwd(), "prisma/sql/m7_constraints.sql"), "utf8"));
    process.env.DATABASE_URL = url.toString();
    ({ prisma: db } = await import("@/lib/prisma"));
    [convertRoute, resolveRoute, acceptRoute, service] = await Promise.all([
      import("@/app/api/m7/customer-orders/[id]/convert/route"),
      import("@/app/api/m7/intake-queue/[id]/resolve/route"),
      import("@/app/api/m7/intake-queue/[id]/accept/route"),
      import("@/modules/m7/order-intake/infra/service"),
    ]);
    vi.stubEnv("M7_USERS", "chg-tester:test-only:MASTER");
    cookie = `${M7_SESSION_COOKIE}=${createM7SessionToken("chg-tester", "MASTER")}`;

    const mfr = await db.manufacturer.create({ data: { code: "NEWNNEW", name: "뉴앤뉴", kind: "CONTRACT", ecountWarehouseCode: "W-NN", active: true } });
    mfrId = mfr.id;
    await db.supplyRuleSet.create({ data: { manufacturerId: mfr.id, versionNo: 1, status: "EFFECTIVE", effectiveAt: new Date("2026-01-01T00:00:00Z"), defaultType: "WT_CONSIGNED", sourceDoc: "seed", createdBy: "chg-tester" } });
    await db.stockSnapshotImport.create({ data: { fileSha256: "chg-stock", asOf: new Date("2026-12-18T00:00:00Z"), importedBy: "chg-tester" } });
    const item = (ecountCode: string, kind: "FINISHED" | "MATERIAL", name: string, spec: string) => ({ ecountCode, ecountItemCode: ecountCode, kind, category: kind === "FINISHED" ? "제품" : "원재료", name, spec, unit: "EA", stockUnit: "EA", isActive: true });
    await db.item.createMany({ data: [item(SIX, "FINISHED", "INCLEAR VA", "6PCS"), item(TWELVE, "FINISHED", "INCLEAR VA", "12PCS"), item("WT0001", "MATERIAL", "어플리케이터 용기", "EA")] });
    const batch = await db.bomUploadBatch.create({ data: { fileName: "s.xlsx", fileSha256: "chg-bom", fileBlobKey: "s", templateVersion: "v2", header: [], status: "VALIDATED", uploadedBy: "chg-tester" } });
    for (const code of [SIX, TWELVE]) {
      const bv = await db.bomVersion.create({ data: { finishedItemId: code, versionNo: 1, status: "DRAFT", baseQty: 96, sourceDoc: "seed", contentHash: `h-${code}`, batch: { connect: { id: batch.id } }, createdBy: "chg-tester", lines: { create: [{ lineNo: "3.1", stage: "PRIMARY", materialItemId: "WT0001", qtyPerBase: 576, unit: "EA", lossRatePct: 0 }] } } });
      await db.bomVersion.update({ where: { id: bv.id }, data: { status: "EFFECTIVE", effectiveAt: new Date("2026-01-01T00:00:00Z") } });
    }
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.$disconnect();
    if (admin) {
      try { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await admin.end(); process.env.DATABASE_URL = baseUrl; }
    }
  });

  it("FF-CHG-1: 미처리 변경·본문 요청이 있는 주문은 전환 409, 생산발주 0건", async () => {
    for (const [no, incoming] of [["CHG-1A", snap("CHG-1A", 192, 96)], ["CHG-1B", null]] as const) {
      const order = await makeOrder(no, snap(no, 96, 96));
      await makeChange(order.id, incoming);
      const res = await convert(order.id);
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("PENDING_ORDER_CHANGE");
      expect(await poOf(no)).toBeNull();
      expect((await db.customerOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("RECEIVED");
    }
  });

  it("FF-CHG-1: 처리 방법 없이 '확인 완료'만 하는 요청은 거부한다", async () => {
    const order = await makeOrder("CHG-1C", snap("CHG-1C", 96, 96));
    const q = await makeChange(order.id, snap("CHG-1C", 192, 96));
    const res = await resolve(q.id, { targetStatus: "CHANGE_CONFIRMED" });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("ACTION_REQUIRED");
    expect((await queue(q.id)).status).toBe("NEEDS_CHANGE_CONFIRM");
  });

  it("FF-CHG-2: 96→192·납기 변경 적용 후 전환하면 생산발주 192 EA, 이력 기록, 최초 원본 불변", async () => {
    const original = snap("CHG-2", 96, 96);
    const order = await makeOrder("CHG-2", original);
    const q = await makeChange(order.id, snap("CHG-2", 192, 96, { dueDate: "2027-03-01" }));
    expect((await resolve(q.id, { action: "APPLY" })).status).toBe(200);

    const after = await db.customerOrder.findUniqueOrThrow({ where: { id: order.id }, include: { editLogs: true } });
    expect(after.dueDate.toISOString().slice(0, 10)).toBe("2027-03-01");
    expect(after.parsedSnapshot).toEqual(original);
    expect(after.editLogs.find((e) => e.field === "eaQty")).toMatchObject({ lineNo: 1, beforeValue: "96", afterValue: "192", editedBy: "chg-tester" });
    expect(after.editLogs.find((e) => e.field === "dueDate")).toMatchObject({ beforeValue: "2027-02-05", afterValue: "2027-03-01" });
    expect(await queue(q.id)).toMatchObject({ status: "CHANGE_CONFIRMED", resolutionAction: "APPLIED", resolvedBy: "chg-tester" });

    expect((await convert(order.id)).status).toBe(201);
    expect((await poOf("CHG-2"))!.lines.map((l) => l.orderQty)).toEqual([192, 96]);
  });

  it("FF-CHG-2: 담당자가 고친 값은 고객이 바꾸지 않은 한 유지하고, 품목 추가·삭제를 반영한다", async () => {
    const order = await makeOrder("CHG-2B", snap("CHG-2B", 96, 96));
    await db.customerOrderLine.update({ where: { id: order.lines[1].id }, data: { eaQty: 100, finishedItemCode: SIX } });
    const q1 = await makeChange(order.id, snap("CHG-2B", 192, 96));
    expect((await resolve(q1.id, { action: "APPLY" })).status).toBe(200);
    expect((await linesOf(order.id)).map((l) => [l.eaQty, l.finishedItemCode])).toEqual([[192, SIX], [100, SIX]]);

    const base = snap("CHG-2B", 192, 96);
    const q2 = await makeChange(order.id, { ...base, lines: [base.lines[0], { ...base.lines[1], lineNo: 3, ea: 48, pcs: 576 }] });
    expect((await resolve(q2.id, { action: "APPLY" })).status).toBe(200);
    expect((await linesOf(order.id)).map((l) => [l.lineNo, l.eaQty])).toEqual([[1, 192], [3, 48]]);
  });

  it("FF-CHG-2: PCS만 바뀌면 기존 EA를 믿지 않고 수량 확인 필요로 돌려 전환을 막는다", async () => {
    const pcsOnly = (pcs: number) => { const s = snap("CHG-2C", null, 96); s.lines[0].pcs = pcs; return s; };
    const order = await makeOrder("CHG-2C", pcsOnly(576));
    await db.customerOrderLine.update({ where: { id: order.lines[0].id }, data: { eaQty: 96, needsQtyReview: false } });
    const q = await makeChange(order.id, pcsOnly(1152));
    expect((await resolve(q.id, { action: "APPLY" })).status).toBe(200);
    expect((await linesOf(order.id))[0]).toMatchObject({ pcsQty: 1152, eaQty: 96, needsQtyReview: true });
    expect((await (await convert(order.id)).json()).code).toBe("INVALID_EA_QTY");
  });

  it("FF-CHG-2: 읽기가 불완전하거나 더 오래된 변경은 적용할 수 없고, 스캔본은 원본 대조가 필요하다", async () => {
    const order = await makeOrder("CHG-2D", snap("CHG-2D", 96, 96));
    const split = await makeChange(order.id, snap("CHG-2D", 192, 96, { hasSplitDelivery: true }));
    const r1 = await resolve(split.id, { action: "APPLY" });
    expect([r1.status, (await r1.json()).code]).toEqual([400, "CHANGE_NOT_APPLICABLE"]);

    const older = await makeChange(order.id, snap("CHG-2D", 144, 96));
    const ocr = await makeChange(order.id, snap("CHG-2D", 192, 96, { ocrUsed: true }));
    const r2 = await resolve(ocr.id, { action: "APPLY" });
    expect([r2.status, (await r2.json()).code]).toEqual([400, "ORIGINAL_CHECK_REQUIRED"]);
    expect((await resolve(ocr.id, { action: "APPLY", confirmOriginalVerified: true })).status).toBe(200);
    const r3 = await resolve(older.id, { action: "APPLY" });
    expect([r3.status, (await r3.json()).code]).toEqual([409, "STALE_CHANGE"]);
    expect((await linesOf(order.id))[0].eaQty).toBe(192);
  });

  it("FF-CHG-2: 변경 적용 뒤 옛 발주서가 다시 오면 중복이 아니라 변경 확인으로 잡는다", async () => {
    const bytes = new Uint8Array(readFileSync(join(process.cwd(), "fixtures/m7/노블스_발주요청서_인클리어VA_231212.pdf")));
    const first = await service.enqueuePdfIntake({ fileName: "a.pdf", bytes, actor: "chg-tester" });
    const { order } = await service.acceptQueueItem({ queueItemId: first.queueItem.id, actor: "chg-tester" });
    const original = first.queueItem.parsedSnapshot as unknown as ParsedOrderSnapshot;
    const changed = { ...original, lines: original.lines.map((l, i) => (i === 0 ? { ...l, ea: 9600, pcs: 57600 } : l)) };
    const q = await makeChange(order.id, changed, { receivedAt: new Date() });
    expect((await resolve(q.id, { action: "APPLY" })).status).toBe(200);
    const again = await service.enqueuePdfIntake({ fileName: "a.pdf", bytes, actor: "chg-tester" });
    expect(again.queueItem.status).toBe("NEEDS_CHANGE_CONFIRM");
    expect((again.queueItem.diffSummary as { originalDiffs: Array<{ field: string }> }).originalDiffs.map((d) => d.field)).toContain("line[1].ea");
  });

  it("FF-CHG-3: 취소 적용 시 CANCELLED, 이후 전환 차단, 재발행 적용 시 되살아난다", async () => {
    const order = await makeOrder("CHG-3", snap("CHG-3", 96, 96));
    const q = await makeChange(order.id, null);
    expect((await resolve(q.id, { action: "CANCEL_ORDER" })).status).toBe(200);
    expect(await db.customerOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "CANCELLED" });
    expect(await queue(q.id)).toMatchObject({ status: "CHANGE_CONFIRMED", resolutionAction: "ORDER_CANCELLED" });
    expect(await db.customerOrderEditLog.count({ where: { customerOrderId: order.id, field: "status", afterValue: "CANCELLED" } })).toBe(1);
    expect((await (await convert(order.id)).json()).code).toBe("ORDER_CANCELLED");

    const reissue = await makeChange(order.id, snap("CHG-3", 48, 96));
    expect((await resolve(reissue.id, { action: "APPLY" })).status).toBe(200);
    expect((await convert(order.id)).status).toBe(201);
    expect((await poOf("CHG-3"))!.lines[0].orderQty).toBe(48);
  });

  it("FF-CHG-4: 전환된 주문은 주문·생산발주·스냅숏을 바꾸지 않고 '생산발주 조정 필요'로 남긴다", async () => {
    const order = await makeOrder("CHG-4", snap("CHG-4", 96, 96));
    expect((await convert(order.id)).status).toBe(201);
    const state = async () => JSON.stringify([
      await db.customerOrder.findUniqueOrThrow({ where: { id: order.id }, include: { lines: { orderBy: { lineNo: "asc" } }, editLogs: true } }),
      await poOf("CHG-4"),
      await db.requirementSnapshot.findMany({ orderBy: { id: "asc" }, include: { lines: { orderBy: { id: "asc" } } } }),
    ]);
    const before = await state();
    const q1 = await makeChange(order.id, snap("CHG-4", 192, 96));
    const q2 = await makeChange(order.id, null);
    expect((await resolve(q1.id, { action: "APPLY" })).status).toBe(200);
    expect((await resolve(q2.id, { action: "CANCEL_ORDER" })).status).toBe(200);
    expect(await state()).toBe(before);
    for (const q of [q1, q2]) expect(await queue(q.id)).toMatchObject({ status: "NEEDS_PRODUCTION_ADJUST", resolutionAction: null, resolvedAt: null });

    expect((await resolve(q1.id, { targetStatus: "EXCLUDED" })).status).toBe(409);
    expect((await resolve(q1.id, { action: "PRODUCTION_ADJUSTED" })).status).toBe(200);
    expect(await queue(q1.id)).toMatchObject({ status: "CHANGE_CONFIRMED", resolutionAction: "PRODUCTION_ADJUSTED" });
    expect(await state()).toBe(before);
  });

  it("FF-CHG-5: 적용과 전환을 동시에 20회 실행해도 옛 수량 생산발주와 '적용됨'이 함께 남지 않는다", async () => {
    const outcomes: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const no = `CHG-5-${i}`;
      const order = await makeOrder(no, snap(no, 96, 96));
      const q = await makeChange(null, snap(no, 192, 96)); // 전환 차단에 걸리지 않게 처리 시점에 주문을 연결한다
      // 짝수 회차는 전환을, 홀수 회차는 적용을 먼저 출발시키고 간격을 넓혀 가며 서로 끼어들게 한다
      const later = <T,>(run: () => Promise<T>) => new Promise((r) => setTimeout(r, i)).then(run);
      const apply = () => resolve(q.id, { action: "APPLY", linkedCustomerOrderId: order.id });
      const [applied] = await Promise.all(
        i % 2 === 0 ? [later(apply), convert(order.id)] : [apply(), later(() => convert(order.id))]
      );
      expect(applied.status).toBe(200);
      const [item, po, lines] = [await queue(q.id), await poOf(no), await linesOf(order.id)];
      if (item.resolutionAction === "APPLIED") {
        expect(lines[0].eaQty).toBe(192);
        if (po) expect(po.lines[0].orderQty).toBe(192);
      } else {
        expect(item.status).toBe("NEEDS_PRODUCTION_ADJUST");
        expect(lines[0].eaQty).toBe(96);
      }
      outcomes.push(String(item.resolutionAction));
    }
    expect(outcomes).toHaveLength(20);
  }, 60_000);

  it("FF-CHG-6: 연결되지 않은 본문 메일은 주문을 지정해야 처리되고, 주문번호가 정확히 1건이면 자동 연결된다", async () => {
    const order = await makeOrder("CHG-6-01", snap("CHG-6-01", 96, 96));
    const q = await makeChange(null, null);
    for (const action of ["CANCEL_ORDER", "REJECT"]) {
      const res = await resolve(q.id, { action });
      expect([res.status, (await res.json()).code]).toEqual([400, "ORDER_LINK_REQUIRED"]);
    }
    expect((await (await resolve(q.id, { action: "CANCEL_ORDER", linkedOrderNo: "CHG-6-99" })).json()).code).toBe("ORDER_NOT_FOUND");
    const noValues = await resolve(q.id, { action: "APPLY", linkedOrderNo: "CHG-6-01" });
    expect([noValues.status, (await noValues.json()).code]).toEqual([400, "NO_CHANGE_VALUES"]);
    expect((await resolve(q.id, { action: "CANCEL_ORDER", linkedOrderNo: "chg-6-01" })).status).toBe(200);
    expect((await db.customerOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("CANCELLED");

    const auto = await service.enqueueBodyReview({ mailSubject: "[긴급] CHG-6-01 발주 취소 요청", mailBody: "부탁드립니다", actor: "chg-tester" });
    expect(auto.linkedCustomerOrderId).toBe(order.id);
    const longer = await service.enqueueBodyReview({ mailSubject: "CHG-6-012 취소", mailBody: "", actor: "chg-tester" });
    expect(longer.linkedCustomerOrderId).toBeNull();
  });

  it("접수 대기 중 다른 발주서가 먼저 접수되면, 내용이 다른 둘째 건은 중복으로 닫지 않는다", async () => {
    const mk = (ea: number) => makeChange(null, snap("CHG-7", ea, 96), { status: "READY_TO_ACCEPT", customerName: "변경고객", businessNo: "111-22-33333", dueDate: new Date("2027-02-05T00:00:00Z") });
    const [a, same, b] = [await mk(96), await mk(96), await mk(192)];
    expect((await acceptRoute.POST(post({}), ctx(a.id))).status).toBe(201);
    expect((await acceptRoute.POST(post({}), ctx(same.id))).status).toBe(200);
    const res = await acceptRoute.POST(post({}), ctx(b.id));
    expect([res.status, (await res.json()).code]).toEqual([409, "CHANGE_CONFIRM_REQUIRED"]);
    expect((await queue(b.id)).status).toBe("NEEDS_CHANGE_CONFIRM");
    expect((await queue(b.id)).linkedCustomerOrderId).toBeTruthy();
  });
});
