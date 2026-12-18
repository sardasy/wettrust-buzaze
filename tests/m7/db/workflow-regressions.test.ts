import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";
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
    [stockRoute, adoptRoute, exportRoute, runtime, storeModule] = await Promise.all([
      import("@/app/api/m7/stock/import/route"), import("@/app/api/m7/mrp/adopt/route"),
      import("@/app/api/m7/deductions/export/route"), import("@/modules/m7/planning-app/infra/runtime"),
      import("@/modules/m7/planning-app/infra/prisma"),
    ]);
    cookie = `${M7_SESSION_COOKIE}=${createM7SessionToken("regression", "STAFF")}`;
    manufacturers = await Promise.all(["A", "B"].map((name) => db.manufacturer.create({
      data: { code: name, name: `Test Manufacturer ${name}`, kind: "CONTRACT", ecountWarehouseCode: `W-${name}` },
    })));
    const vendor = await db.vendor.create({
      data: { name: "Test Vendor", businessRegNo: "000-00-00000", businessRegNoDigits: "0000000000", ecountVendorCode: "V-1" },
    });
    vendorId = vendor.id;
  });

  afterAll(async () => {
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

  const adopt = (ids: string[], date = orderDate) => adoptRoute.POST(new Request("http://localhost", {
    method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ mrpRunLineIds: ids, orderDate: date }),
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
    await db.item.create({ data: { name: "Race", ecountCode: "RACE", vendorId } });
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
    expect(await (await overview()).json()).toMatchObject({ pendingPostingCount: 0, interruptedExportCount: 1 });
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
    expect(await (await overview()).json()).toMatchObject({
      interruptedExportCount: 0, exportBatches: [{ id: batch.id, downloadAvailable: true }],
    });
  });
});
