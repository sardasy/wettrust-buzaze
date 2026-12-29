import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";
import { BOM_HEADER, MATERIAL_HEADER_REQUIRED, SHEET_BOM, SHEET_MATERIALS } from "@/modules/m7/bom/template";
import { readWorkbook, writeWorkbook, type Cell } from "@/modules/m7/excel-io";

const baseUrl = process.env.DATABASE_URL;
const schema = `m7_workflow_${process.pid}`;
const date = new Date("2095-01-20T00:00:00Z");
const orderDate = "2095-01-01";

describe.skipIf(!baseUrl)("M7 PostgreSQL workflow regressions", () => {
  let db: PrismaClient;
  let admin: pg.Client;
  let stockRoute: typeof import("@/app/api/m7/stock/import/route");
  let adoptRoute: typeof import("@/app/api/m7/mrp/adopt/route");
  let bomUploadRoute: typeof import("@/app/api/m7/bom/upload/route");
  let bomApplyRoute: typeof import("@/app/api/m7/bom/activate/route");
  let productionRoute: typeof import("@/app/api/m7/production-orders/route");
  let confirmRoute: typeof import("@/app/api/m7/production-lines/[id]/confirm/route");
  let exportRoute: typeof import("@/app/api/m7/deductions/export/route");
  let runtime: typeof import("@/modules/m7/planning-app/infra/runtime");
  let storeModule: typeof import("@/modules/m7/planning-app/infra/prisma");
  let cookie: string;
  let manufacturers: Awaited<ReturnType<PrismaClient["manufacturer"]["findMany"]>>;
  let vendorId: string;

  beforeAll(async () => {
    const url = new URL(baseUrl!);
    url.searchParams.set("schema", schema);
    admin = new pg.Client({ connectionString: baseUrl });
    await admin.connect();
    execFileSync(process.execPath, [
      join(process.cwd(), "node_modules/prisma/build/index.js"), "db", "push", "--skip-generate",
    ], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" });
    await admin.query(`SET search_path TO "${schema}"`);
    await admin.query(readFileSync(join(process.cwd(), "prisma/sql/m7_constraints.sql"), "utf8"));
    process.env.DATABASE_URL = url.toString();
    ({ prisma: db } = await import("@/lib/prisma"));
    [stockRoute, adoptRoute, exportRoute, runtime, storeModule, bomUploadRoute, bomApplyRoute, productionRoute, confirmRoute] = await Promise.all([
      import("@/app/api/m7/stock/import/route"), import("@/app/api/m7/mrp/adopt/route"),
      import("@/app/api/m7/deductions/export/route"), import("@/modules/m7/planning-app/infra/runtime"),
      import("@/modules/m7/planning-app/infra/prisma"), import("@/app/api/m7/bom/upload/route"),
      import("@/app/api/m7/bom/activate/route"), import("@/app/api/m7/production-orders/route"),
      import("@/app/api/m7/production-lines/[id]/confirm/route"),
    ]);
    vi.stubEnv("M7_USERS", "regression:test-only:MASTER");
    cookie = `${M7_SESSION_COOKIE}=${createM7SessionToken("regression", "MASTER")}`;
    manufacturers = await Promise.all(["A", "B"].map((name) => db.manufacturer.create({
      data: { code: name, name: `Test Manufacturer ${name}`, kind: "CONTRACT", ecountWarehouseCode: `W-${name}` },
    })));
    const vendor = await db.vendor.create({
      data: { name: "Test Vendor", businessRegNo: "000-00-00000", businessRegNoDigits: "0000000000", ecountVendorCode: "V-1" },
    });
    vendorId = vendor.id;
  }, 30_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.$disconnect();
    if (admin) {
      try {
        await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await admin.end();
      }
    }
    if (baseUrl) process.env.DATABASE_URL = baseUrl;
  });

  const stockFile = (header: string[], rows: Cell[][]) => writeWorkbook([{ name: "stock", header, rows }]);
  async function upload(bytes: Uint8Array, warehouse?: string) {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], "stock.xlsx"));
    if (warehouse) form.set("warehouseCode", warehouse);
    return stockRoute.POST(new Request("http://localhost", { method: "POST", headers: { cookie }, body: form }));
  }

  async function stockQuantities(itemCode: string) {
    const snapshot = await new storeModule.PrismaPlanningStore().latestStock();
    return Object.fromEntries(snapshot?.rows.filter((row) => row.itemCode === itemCode)
      .map((row) => [row.warehouseCode, row.qty.toNumber()]) ?? []);
  }

  it("scopes identical files to their warehouse and preserves a warehouse snapshot when a row is invalid", async () => {
    const bytes = await stockFile(["품목코드", "재고"], [["STOCK", 10], ["STOCK-OTHER", 30]]);
    const first = await upload(bytes, "W-A");
    const second = await upload(bytes, "W-B");
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ duplicate: false });
    expect(await (await upload(bytes, "W-A")).json()).toMatchObject({ duplicate: true });
    expect(await stockQuantities("STOCK")).toEqual({ "W-A": 10, "W-B": 10 });

    const broken = await stockFile(["품목코드", "재고"], [["STOCK", 23], ["STOCK-OTHER", "bad"]]);
    const response = await upload(broken, "W-A");
    expect(response.status).toBe(400);
    expect(await stockQuantities("STOCK")).toEqual({ "W-A": 10, "W-B": 10 });
    expect(await stockQuantities("STOCK-OTHER")).toEqual({ "W-A": 30, "W-B": 30 });
    expect(await db.stockSnapshotImport.count()).toBe(2);
  });

  it("retains both warehouse changes when partial uploads run concurrently", async () => {
    const files = await Promise.all([21, 32].map((qty) =>
      stockFile(["품목코드", "재고"], [["STOCK", qty]])
    ));
    const responses = await Promise.all([upload(files[0], "W-A"), upload(files[1], "W-B")]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(await stockQuantities("STOCK")).toEqual({ "W-A": 21, "W-B": 32 });
  });

  async function demand(code: string, manufacturerId: string, stockUnit = "EA") {
    return db.$transaction(async (tx) => {
      const order = await tx.productionOrder.create({
        data: { orderNo: `${code}-${manufacturerId}`, orderedOn: date, createdBy: "regression", manufacturerId },
      });
      const line = await tx.productionOrderLine.create({
        data: { orderId: order.id, lineNo: 1, finishedItemId: "FG", orderQty: 120, dueDate: date },
      });
      const snapshot = await tx.requirementSnapshot.create({
        data: {
          poLineId: line.id, bomVersionId: "bom", supplyRuleSetId: "rules", orderQty: 120, baseQty: 120, fixedBy: "regression",
          lines: { create: {
            bomLineNo: "1", materialItemId: code, stage: "PRIMARY", procurementType: "WT_CONSIGNED", bomUnit: stockUnit,
            qtyPerBase: 120, lossRatePct: 0, containerRule: "PROPORTIONAL", stockUnit, conversionFactor: 1,
            grossStockQty: 120, tracked: true,
          } },
        },
        include: { lines: true },
      });
      await tx.productionOrderLine.update({ where: { id: line.id }, data: { status: "CONFIRMED" } });
      return snapshot;
    });
  }

  async function runMrp(code: string) {
    const run = await runtime.getM7().planning.runMrp("regression");
    return db.mrpRunLine.findMany({ where: { runId: run.id, materialItemId: code } });
  }

  const adopt = (ids: string[], date = orderDate, vendorByMaterial?: Record<string, string>, extra: Record<string, unknown> = {}) => adoptRoute.POST(new Request("http://localhost", {
    method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ mrpRunLineIds: ids, orderDate: date, vendorByMaterial, ...extra }),
  }));

  it("rejects stale runs and unverified units, exports converted quantities to each actual warehouse", async () => {
    const item = await db.item.create({ data: {
      name: "Boxed Material", ecountCode: "BOXED", ecountItemCode: "BOXED", unit: "BOX",
      stockUnit: "EA", defaultUnitPrice: 15, vendorId,
      conversions: { create: { bomUnit: "BOX", factor: 12 } },
    } });
    for (const manufacturer of manufacturers) await demand("BOXED", manufacturer.id);
    const older = await runMrp("BOXED");
    const latest = await runMrp("BOXED");

    expect((await adopt(older.map((line) => line.id))).status).toBe(409);
    const unverified = await adopt(latest.map((line) => line.id));
    expect(await unverified.json()).toMatchObject({ code: "UNVERIFIED_CONVERSION" });

    await db.unitConversion.updateMany({ where: { itemId: item.id }, data: { verifiedAt: date, verifiedBy: "master" } });
    const res = await adopt(latest.map((line) => line.id));
    const adopted = await res.json();
    expect(res.status, JSON.stringify(adopted)).toBe(200);
    expect(adopted.orders).toHaveLength(2);
    const poIds = adopted.orders.map((order: { id: string }) => order.id);
    const lines = await db.purchaseOrderLine.findMany({ where: { orderId: { in: poIds } } });
    expect(lines.map((line) => [line.unit, line.orderQty.toNumber()])).toEqual([["BOX", 10], ["BOX", 10]]);
    const { exportPurchaseOrdersToEcount } = await import("@/modules/procurement/ecount-export");
    const file = await exportPurchaseOrdersToEcount({ poIds });
    const [sheet] = Object.values(await readWorkbook(file.buffer));
    expect(sheet.rows.map((row) => [row.cells[5], row.cells[14]]).sort()).toEqual([["W-A", 10], ["W-B", 10]]);
    const after = await runMrp("BOXED");
    expect(after.map((line) => line.suggestedQty.toNumber())).toEqual([0, 0]);
  });

  it("blocks adoption when open supply changes after the latest run", async () => {
    const manufacturer = manufacturers[0];
    const item = await db.item.create({ data: { name: "Stale", ecountCode: "STALE", vendorId } });
    await demand("STALE", manufacturer.id);
    const [line] = await runMrp("STALE");
    await db.purchaseOrder.create({ data: {
      poNumber: "MANUAL-SUPPLY", vendorId, orderDate, requestedDeliveryDate: orderDate,
      lines: { create: {
        lineCode: "MANUAL-SUPPLY-L01", itemId: item.id, itemName: item.name, manufacturerId: manufacturer.id,
        orderQty: 10, unitPrice: 1, isConsigned: true,
      } },
    } });
    const res = await adopt([line.id]);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "STALE_MRP" });
  });

  it("commits at most one order for concurrent adoption of the same recommendation", async () => {
    await db.item.create({ data: { name: "Race", ecountCode: "RACE", vendorId, defaultUnitPrice: 1 } });
    await demand("RACE", manufacturers[0].id);
    const [line] = await runMrp("RACE");
    const results = await Promise.all([adopt([line.id], "2095-01-02"), adopt([line.id], "2095-01-03")]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    const adoption = await db.suggestionAdoption.findUniqueOrThrow({ where: { mrpRunLineId: line.id } });
    expect(await db.purchaseOrderLine.count({ where: { itemName: "Race" } })).toBe(1);
    await expect(db.suggestionAdoption.create({ data: {
      mrpRunLineId: adoption.mrpRunLineId, purchaseOrderLineId: "different-line", adoptedBy: "regression",
    } })).rejects.toMatchObject({ code: "P2002" });
  });

  it("requires a price for unpriced materials and never turns a missing price into a free order", async () => {
    await db.item.create({ data: { name: "Unpriced", ecountCode: "UNPRICED", vendorId } });
    await demand("UNPRICED", manufacturers[0].id);
    const [line] = await runMrp("UNPRICED");
    const missing = await adopt([line.id]);
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ code: "PRICE_REQUIRED" });
    for (const bad of [-1, "abc", null]) {
      expect(await (await adopt([line.id], orderDate, undefined, { unitPriceByMaterial: { UNPRICED: bad } })).json()).toMatchObject({ code: "PRICE_REQUIRED" });
    }
    expect(await db.purchaseOrderLine.count({ where: { itemName: "Unpriced" } })).toBe(0);

    const res = await adopt([line.id], orderDate, undefined, { unitPriceByMaterial: { UNPRICED: 34.5 } });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const created = await db.purchaseOrderLine.findFirstOrThrow({ where: { itemName: "Unpriced" } });
    expect([created.unitPrice.toNumber(), created.paymentType]).toEqual([34.5, "PAID"]);
  });

  it("creates a free line only when the operator explicitly enters 0", async () => {
    await db.item.create({ data: { name: "FreeSample", ecountCode: "FREE", vendorId } });
    await demand("FREE", manufacturers[0].id);
    const [line] = await runMrp("FREE");
    expect((await adopt([line.id], orderDate, undefined, { unitPriceByMaterial: { FREE: 0 } })).status).toBe(200);
    expect((await db.purchaseOrderLine.findFirstOrThrow({ where: { itemName: "FreeSample" } })).paymentType).toBe("FREE");
  });

  it("requires a real delivery date once the need date has passed, and still counts that order in MRP", async () => {
    await db.item.create({ data: { name: "Late", ecountCode: "LATE", vendorId, defaultUnitPrice: 10 } });
    await demand("LATE", manufacturers[0].id);
    const [line] = await runMrp("LATE");
    const need = line.needDate!.toISOString().slice(0, 10);
    const after = "2095-01-25";
    expect(need < after).toBe(true);
    expect(await (await adopt([line.id], after)).json()).toMatchObject({ code: "DELIVERY_DATE_REQUIRED" });
    for (const bad of ["2095-01-24", "2095-02-30"]) {
      expect(await (await adopt([line.id], after, undefined, { deliveryDate: bad })).json()).toMatchObject({ code: "INVALID_INPUT" });
    }
    const res = await adopt([line.id], after, undefined, { deliveryDate: "2095-02-03" });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const po = await db.purchaseOrder.findFirstOrThrow({ where: { lines: { some: { itemName: "Late" } } } });
    expect(po.requestedDeliveryDate).toBe("2095-02-03");
    // 늦게 오는 발주라도 이미 이 소요를 위해 낸 것이므로 같은 수량을 다시 권고하지 않는다
    expect((await runMrp("LATE")).map((l) => l.suggestedQty.toNumber())).toEqual([0]);
  });

  function bomRow(fg: string, material: string, qty: number) {
    return [fg, fg, 120, "1", "1차 용기", material, material, null, null, qty, "EA", 0, null, "REV-1", null, null];
  }

  function bomFile(rows: Cell[][]) {
    return writeWorkbook([
      { name: SHEET_BOM, header: [...BOM_HEADER], rows },
      { name: SHEET_MATERIALS, header: [...MATERIAL_HEADER_REQUIRED], rows: [] },
    ]);
  }

  async function uploadBom(bytes: Uint8Array) {
    const body = new FormData();
    body.set("file", new File([new Uint8Array(bytes)], "bom.xlsx"));
    return bomUploadRoute.POST(new Request("http://localhost", { method: "POST", headers: { cookie }, body }));
  }

  async function createBomItems(codes: string[], material: string) {
    await db.item.createMany({ data: [
      ...codes.map((code) => ({ ecountCode: code, name: code, kind: "FINISHED" as const })),
      { ecountCode: material, name: material, stockUnit: "EA" },
    ] });
  }

  it("applies valid uploads immediately, preserves the previous version and audits the operator", async () => {
    await createBomItems(["AUTO-FG", "BAD-FG"], "AUTO-MAT");
    expect((await bomUploadRoute.POST(new Request("http://localhost", { method: "POST" }))).status).toBe(401);
    const first = await bomFile([bomRow("AUTO-FG", "AUTO-MAT", 120)]);
    const response = await uploadBom(first);
    expect(response.status).toBe(200);
    const uploaded = await response.json();
    expect(uploaded.appliedVersionIds).toHaveLength(1);
    expect(await (await uploadBom(first)).json()).toMatchObject({ reused: true, appliedVersionIds: [] });

    const invalid = await uploadBom(await bomFile([bomRow("AUTO-FG", "AUTO-MAT", 130), bomRow("BAD-FG", "MISSING", 120)]));
    expect(await invalid.json()).toMatchObject({ status: "REJECTED", createdVersionIds: [], appliedVersionIds: [] });
    expect(await db.bomVersion.count({ where: { finishedItemId: "AUTO-FG" } })).toBe(1);

    const next = await uploadBom(await bomFile([bomRow("AUTO-FG", "AUTO-MAT", 240)]));
    expect((await next.json()).appliedVersionIds).toHaveLength(1);
    const versions = await db.bomVersion.findMany({ where: { finishedItemId: "AUTO-FG" }, orderBy: { versionNo: "asc" } });
    expect(versions.map(({ status }) => status)).toEqual(["SUPERSEDED", "EFFECTIVE"]);
    expect(versions[0].supersededAt).toEqual(versions[1].effectiveAt);
    const audit = await db.approvalRecord.findFirstOrThrow({ where: { subjectId: versions[1].id, decision: "APPLIED" } });
    expect(audit).toMatchObject({ requestedBy: "regression", decidedBy: "regression", decidedAt: versions[1].effectiveAt });
    await expect(db.bomLine.updateMany({ where: { versionId: versions[1].id }, data: { qtyPerBase: 500 } }))
      .rejects.toThrow("BOM line is locked");
  });

  it("previews both legacy statuses, excludes invalid BOMs, and requires a fresh preview before publication", async () => {
    const codes = ["LEG-DRAFT", "LEG-APPROVED", "LEG-BLOCKED"];
    await createBomItems(codes, "LEG-MAT");
    const staged = await runtime.getM7().bom.upload({
      file: await bomFile(codes.map((code) => bomRow(code, "LEG-MAT", 120))), fileName: "legacy.xlsx", uploadedBy: "original-author",
    });
    const versions = await db.bomVersion.findMany({ where: { id: { in: staged.createdVersionIds } } });
    const approved = versions.find((version) => version.finishedItemId === "LEG-APPROVED")!;
    const blocked = versions.find((version) => version.finishedItemId === "LEG-BLOCKED")!;
    const oldDecision = new Date("2025-11-01T00:00:00Z");
    await db.bomVersion.update({ where: { id: approved.id }, data: { status: "APPROVED", decidedAt: oldDecision } });
    const preview = () => bomApplyRoute.GET(new Request("http://localhost", { headers: { cookie } }));
    const apply = (token?: string) => bomApplyRoute.POST(new Request("http://localhost", {
      method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ token }),
    }));
    expect((await apply()).status).toBe(400);
    const first = await (await preview()).json();
    expect(first.targets.map((target: { status: string }) => target.status)).toEqual(["APPROVED", "DRAFT", "DRAFT"]);
    expect(await db.bomVersion.count({ where: { id: { in: staged.createdVersionIds }, status: "EFFECTIVE" } })).toBe(0);

    await db.bomLine.updateMany({ where: { versionId: blocked.id }, data: { materialItemId: "DELETED-ITEM" } });
    expect((await apply(first.token)).status).toBe(409);
    const second = await (await preview()).json();
    expect(second.targets).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: blocked.id, eligible: false, issues: expect.arrayContaining([expect.objectContaining({ ruleCode: "R04" })]) }),
    ]));
    const outcomes = await Promise.all([apply(second.token), apply(second.token)]);
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([200, 409]);
    const applied = outcomes.find((outcome) => outcome.ok)!;
    expect(await applied.json()).toMatchObject({ activatedCount: 2 });
    expect((await db.bomVersion.findUniqueOrThrow({ where: { id: blocked.id } })).status).toBe("DRAFT");
    expect((await db.bomVersion.findUniqueOrThrow({ where: { id: approved.id } })).decidedAt).toEqual(oldDecision);
    expect(await db.approvalRecord.findFirst({ where: { subjectId: approved.id, decision: "APPLIED" } }))
      .toMatchObject({ requestedBy: "original-author", decidedBy: "regression" });
  });

  it("atomically creates, confirms and runs MRP for the logged-in operator, while allowing optional drafts", async () => {
    await createBomItems(["ORDER-FG", "NO-BOM"], "ORDER-MAT");
    const active = await uploadBom(await bomFile([bomRow("ORDER-FG", "ORDER-MAT", 120)]));
    const [bomId] = (await active.json()).appliedVersionIds;
    const manufacturerId = manufacturers[0].id;
    await db.supplyRuleSet.create({ data: {
      manufacturerId, versionNo: 1, status: "EFFECTIVE", effectiveAt: new Date("2025-01-01"), defaultType: "WT_CONSIGNED", createdBy: "regression",
    } });
    const line = (finishedItemCode: string) => ({ finishedItemCode, orderQty: 120, dueDate: "2095-01-20" });
    const create = (orderNo: string, mode: "CONFIRM" | "DRAFT", lines = [line("ORDER-FG")], session = cookie) =>
      productionRoute.POST(new Request("http://localhost", {
        method: "POST", headers: { cookie: session, "content-type": "application/json" },
        body: JSON.stringify({ orderNo, manufacturerId, mode, lines }),
      }));

    const priorRuns = await db.mrpRun.count();
    const failed = await create("ROLLBACK", "CONFIRM", [line("ORDER-FG"), line("NO-BOM")]);
    expect(failed.status).toBe(400);
    expect(await failed.json()).toMatchObject({ code: "NO_EFFECTIVE_BOM" });
    expect(await db.productionOrder.findUnique({ where: { orderNo: "ROLLBACK" } })).toBeNull();
    expect(await db.requirementSnapshot.count({ where: { bomVersionId: bomId } })).toBe(0);
    expect(await db.mrpRun.count()).toBe(priorRuns);

    // Fail the final write after the order and requirement snapshot have both been created.
    await db.$executeRaw`ALTER TABLE "MrpRun" ADD CONSTRAINT mrp_test_failure CHECK ("runBy" <> 'regression') NOT VALID`;
    try {
      const failedMrp = await create("MRP-ROLLBACK", "CONFIRM", [line("ORDER-FG")]);
      expect(failedMrp.status).not.toBe(401);
      expect(failedMrp.ok).toBe(false);
      expect(await db.productionOrder.findUnique({ where: { orderNo: "MRP-ROLLBACK" } })).toBeNull();
      expect(await db.requirementSnapshot.count({ where: { bomVersionId: bomId } })).toBe(0);
      expect(await db.mrpRun.count()).toBe(priorRuns);
    } finally {
      await db.$executeRaw`ALTER TABLE "MrpRun" DROP CONSTRAINT mrp_test_failure`;
    }

    const response = await create("CONFIRMED-ORDER", "CONFIRM");
    const order = await response.json();
    expect(response.status, JSON.stringify(order)).toBe(201);
    expect(order).toMatchObject({ createdBy: "regression", lines: [{ status: "CONFIRMED", confirmedBy: "regression" }] });
    expect(await db.mrpRun.findUnique({ where: { id: order.mrpRunId }, include: { lines: true } })).toMatchObject({
      runBy: "regression", lines: expect.arrayContaining([expect.objectContaining({ materialItemId: "ORDER-MAT" })]),
    });
    await uploadBom(await bomFile([bomRow("ORDER-FG", "ORDER-MAT", 240)]));
    const snapshot = await db.requirementSnapshot.findFirstOrThrow({ where: { poLineId: order.lines[0].id } });
    expect(snapshot).toMatchObject({ bomVersionId: bomId, fixedBy: "regression", status: "ACTIVE" });

    const draft = await (await create("DRAFT-ORDER", "DRAFT")).json();
    expect(draft.lines[0].status).toBe("DRAFT");
    expect(draft.mrpRunId).toBeUndefined();
    const id = draft.lines[0].id;
    const confirmation = await confirmRoute.POST(new Request("http://localhost", { method: "POST", headers: { cookie } }), {
      params: Promise.resolve({ id }),
    });
    expect(confirmation.status).toBe(200);
    expect(await confirmation.json()).toMatchObject({ fixedBy: "regression", mrpRunId: expect.any(String) });
    expect(await db.requirementSnapshot.count({ where: { poLineId: id, status: "ACTIVE" } })).toBe(1);
  });

  it("suggests a recent vendor, remembers the operator's selection with the purchase, and audits the change", async () => {
    const item = await db.item.create({ data: { name: "Remember Vendor", ecountCode: "REMEMBER", defaultUnitPrice: 1 } });
    const recentVendor = await db.vendor.create({ data: {
      name: "Recent Vendor", businessRegNo: "100-00-00000", businessRegNoDigits: "1000000000",
    } });
    await db.purchaseOrder.create({ data: {
      poNumber: "RECENT-REMEMBER", orderDate, vendorId: recentVendor.id,
      lines: { create: { lineCode: "RECENT-REMEMBER-1", itemId: item.id, itemName: item.name, orderQty: 1, unitPrice: 1 } },
    } });
    await demand("REMEMBER", manufacturers[0].id);
    const [line] = await runMrp("REMEMBER");
    const { GET: overview } = await import("@/app/api/m7/overview/route");
    const result = await (await overview(new Request("http://localhost/api/m7/overview", { headers: { cookie } }))).json();
    expect(result.latestMrpRun.lines.find((row: { id: string }) => row.id === line.id).vendorId).toBe(recentVendor.id);

    const rejected = await adopt([line.id], orderDate, { REMEMBER: "missing-vendor" });
    expect(rejected.status).toBe(400);
    expect((await db.item.findUniqueOrThrow({ where: { id: item.id } })).vendorId).toBeNull();

    const saved = await adopt([line.id], orderDate, { REMEMBER: vendorId });
    expect(saved.status).toBe(200);
    expect((await db.item.findUniqueOrThrow({ where: { id: item.id } })).vendorId).toBe(vendorId);
    const audit = await db.approvalRecord.findFirstOrThrow({ where: { subjectId: item.id, decision: "VENDOR_SELECTED" } });
    expect(audit.decidedBy).toBe("regression");
    expect(JSON.parse(audit.comment!)).toMatchObject({ previousVendorId: null, vendorId });

    await demand("REMEMBER", manufacturers[1].id);
    const fresh = await runMrp("REMEMBER");
    const newLine = fresh.find((candidate) => candidate.manufacturerId === manufacturers[1].id)!;
    const defaulted = await adopt([newLine.id], orderDate);
    expect(defaulted.status).toBe(200);
    const { orders } = await defaulted.json();
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: orders[0].id } })).vendorId).toBe(vendorId);
  });

  it("recovers an interrupted legacy export and retries a failed generation without losing or duplicating postings", async () => {
    const manufacturer = manufacturers[0];
    const snapshot = await demand("EXPORT", manufacturer.id);
    const completion = await db.productionCompletion.create({ data: {
      poLineId: snapshot.poLineId, seq: 1, qty: 1, cumulativeQty: 1, completedOn: date,
      sourceKey: "EXPORT", enteredBy: "regression",
    } });
    const posting = await db.consumptionPosting.create({ data: {
      completionId: completion.id, requirementLineId: snapshot.lines[0].id, materialItemId: "EXPORT",
      manufacturerId: manufacturer.id, warehouseCode: manufacturer.ecountWarehouseCode, qtyStockUnit: 1, unit: "EA", postedOn: date,
    } });
    const store = new storeModule.PrismaPlanningStore();
    const failGeneration = () => store.createExport(async () => { throw new Error("file generation failed"); });
    await expect(failGeneration()).rejects.toThrow("file generation failed");
    expect(await db.ecountExportBatch.count()).toBe(0);
    expect(await db.consumptionPosting.findUnique({ where: { id: posting.id } })).toMatchObject({
      status: "PENDING_EXPORT", exportBatchId: null,
    });
    const batch = await db.ecountExportBatch.create({ data: {
      id: "interrupted", fileSha256: "pending:interrupted", blobKey: "exports/interrupted.xlsx",
      rowCount: 1, createdBy: "original",
    } });
    await db.consumptionPosting.update({ where: { id: posting.id }, data: { status: "EXPORTED", exportBatchId: batch.id } });
    await expect(failGeneration()).rejects.toThrow("file generation failed");
    const { GET: overview } = await import("@/app/api/m7/overview/route");
    expect(await (await overview(new Request("http://localhost/api/m7/overview", { headers: { cookie } }))).json()).toMatchObject({ pendingPostingCount: 0, interruptedExportCount: 1 });
    expect((await db.ecountExportBatch.findUniqueOrThrow({ where: { id: batch.id } })).fileBytes).toBeNull();

    const create = () => exportRoute.POST(new Request("http://localhost", { method: "POST", headers: { cookie } }));
    const responses = await Promise.all([create(), create()]);
    expect(responses.map((res) => res.status).sort()).toEqual([200, 204]);
    const response = responses.find((res) => res.status === 200)!;
    expect(response.headers.get("x-m7-export-batch")).toBe(batch.id);
    const file = new Uint8Array(await response.arrayBuffer());
    const retry = await exportRoute.GET(new Request("http://localhost?batchId=interrupted", { headers: { cookie } }));
    expect(retry.status).toBe(200);
    expect(new Uint8Array(await retry.arrayBuffer())).toEqual(file);
    expect((await db.ecountExportBatch.findUniqueOrThrow({ where: { id: batch.id } })).fileSha256).not.toMatch(/^pending:/);
    expect(await (await overview(new Request("http://localhost/api/m7/overview", { headers: { cookie } }))).json()).toMatchObject({
      interruptedExportCount: 0, exportBatches: [{ id: batch.id, downloadAvailable: true }],
    });
  });
});
