import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";
import { writeWorkbook } from "@/modules/m7/excel-io";

const baseUrl = process.env.DATABASE_URL;
const schema = `m7_cutoff_${process.pid}`;

describe.skipIf(!baseUrl)("창고별 재고 기준일 (ADR-004 · docs/specs/m7-stock-cutoff.md)", () => {
  let db: PrismaClient;
  let admin: pg.Client;
  let cookie: string;
  let stockRoute: typeof import("@/app/api/m7/stock/import/route");
  let transfersRoute: typeof import("@/app/api/m7/transfers/route");
  let reconRoute: typeof import("@/app/api/m7/stock/monthly-recon/route");
  let overviewRoute: typeof import("@/app/api/m7/overview/route");
  let runtime: typeof import("@/modules/m7/planning-app/infra/runtime");
  let sejong: string;
  let nn: string;
  let itemId: string;
  let vendorId: string;
  let seq = 0;
  const files = new Map<string, Uint8Array>();

  const authed = (init: RequestInit = {}) => new Request("http://localhost/x", { ...init, headers: { cookie } });
  async function post(date: string, rows: [string, number, string?][], confirm = false) {
    const form = new FormData();
    // 엑셀에는 만든 시각이 들어가므로, 같은 내용은 같은 파일을 다시 씁니다.
    const key = JSON.stringify([date, rows]);
    const bytes = files.get(key) ?? await writeWorkbook([{ name: "stock", header: ["창고코드", "품목코드", "재고"], rows: rows.map(([wh, q, code]) => [wh, code ?? "MAT", q]) }]);
    files.set(key, bytes);
    form.set("file", new File([new Uint8Array(bytes)], "stock.xlsx"));
    if (confirm) form.set("confirmNoMaterials", "true");
    form.set("asOf", date);
    const res = await stockRoute.POST(authed({ method: "POST", body: form }));
    return { status: res.status, json: await res.json() };
  }
  async function upload(date: string, rows: [string, number, string?][]) {
    const { status, json } = await post(date, rows);
    expect(status, JSON.stringify(json)).toBe(200);
    return json;
  }
  /** 뉴앤뉴 생산발주 150개(MAT 1:1)와 전기 하나를 만듭니다. */
  async function postingFor(qty: number, date: string, status: "PENDING_EXPORT" | "EXPORTED" = "PENDING_EXPORT", warehouseCode = "W-NN") {
    const n = ++seq;
    const order = await db.productionOrder.create({
      data: {
        orderNo: `PO-${n}`, manufacturerId: nn, orderedOn: new Date("2026-12-01"), createdBy: "t",
        lines: { create: { lineNo: 1, finishedItemId: "FG", orderQty: 150, dueDate: new Date("2027-02-01"), status: "DRAFT" } },
      },
      include: { lines: true },
    });
    const snapshot = await db.requirementSnapshot.create({
      data: {
        poLineId: order.lines[0].id, bomVersionId: "B", supplyRuleSetId: "R", orderQty: 150, baseQty: 100, calcVersion: "MRP-1", fixedBy: "t",
        lines: { create: {
          bomLineNo: "1", materialItemId: "MAT", stage: "PRIMARY", procurementType: "WT_CONSIGNED", qtyPerBase: "100", lossRatePct: "0",
          containerRule: "PROPORTIONAL", bomUnit: "EA", stockUnit: "EA", conversionFactor: "1", grossStockQty: "150", tracked: true,
        } },
      },
      include: { lines: true },
    });
    await db.productionOrderLine.update({ where: { id: order.lines[0].id }, data: { status: "CONFIRMED" } });
    const completion = await db.productionCompletion.create({
      data: { poLineId: order.lines[0].id, seq: 1, qty, cumulativeQty: qty, completedOn: new Date(date), sourceKey: `K-${n}`, enteredBy: "t" },
    });
    return db.consumptionPosting.create({
      data: {
        completionId: completion.id, requirementLineId: snapshot.lines[0].id,
        materialItemId: "MAT", manufacturerId: nn, warehouseCode, qtyStockUnit: String(qty), unit: "EA", postedOn: new Date(date), status,
      },
    });
  }
  async function consigned(manufacturerId: string, orderQty: number, per = 1) {
    const n = ++seq;
    const po = await db.purchaseOrder.create({
      data: {
        poNumber: `BPO-${n}`, vendorId, orderDate: "2026-12-01", requestedDeliveryDate: "2026-12-26",
        lines: { create: { lineCode: `BL-${n}`, itemId, itemName: "자재", orderQty, unitPrice: 1, isConsigned: true, manufacturerId, stockUnitsPerOrderUnit: per } },
      },
      include: { lines: true },
    });
    return (quantity: number, receiptDate: string, type: "RECEIPT" | "RETURN" = "RECEIPT", status: "CONFIRMED" | "PENDING" = "CONFIRMED") =>
      db.receipt.create({ data: { receiptCode: `R-${++seq}`, poLineId: po.lines[0].id, receiptDate, type, quantity, status, source: "MANUAL" } });
  }
  async function mrp() {
    const r = await runtime.getM7({ now: () => new Date("2026-12-28T03:00:00Z") }).planning.calculateMrp();
    const l = r.lines.find((x) => x.manufacturerId === nn)!;
    return { projected: l.projectedStock.toNumber(), sejong: l.sejongUsableQty.toNumber(), transfer: l.transferSuggestedQty.toNumber(), buy: l.suggestedQty.toNumber() };
  }
  const transfer = (qty: number) => transfersRoute.POST(authed({ method: "POST", body: JSON.stringify({ manual: { manufacturerId: nn, materialItemCode: "MAT", qty } }) }));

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
    [stockRoute, transfersRoute, reconRoute, overviewRoute, runtime] = await Promise.all([
      import("@/app/api/m7/stock/import/route"), import("@/app/api/m7/transfers/route"), import("@/app/api/m7/stock/monthly-recon/route"),
      import("@/app/api/m7/overview/route"), import("@/modules/m7/planning-app/infra/runtime"),
    ]);
    vi.stubEnv("M7_USERS", "cutoff:test-only:MASTER");
    cookie = `${M7_SESSION_COOKIE}=${createM7SessionToken("cutoff", "MASTER")}`;
    const mk = (code: string, name: string, kind: "OWN_PLANT" | "CONTRACT", ecountWarehouseCode: string) => db.manufacturer.create({ data: { code, name, kind, ecountWarehouseCode } });
    sejong = (await mk("SEJONG", "세종", "OWN_PLANT", "W-SJ")).id;
    nn = (await mk("NEWNNEW", "뉴앤뉴", "CONTRACT", "W-NN")).id;
    await mk("DIA", "다이아제약", "CONTRACT", "W-DIA");
    itemId = (await db.item.create({ data: { ecountCode: "MAT", name: "자재", unit: "EA", stockUnit: "EA" } })).id;
    vendorId = (await db.vendor.create({ data: { name: "V", businessRegNo: "1", businessRegNoDigits: "1" } })).id;
  }, 30_000);

  beforeEach(async () => {
    await admin.query(`SET session_replication_role = replica; TRUNCATE "StockSnapshotImport","StockSnapshotRow","ProductionOrder","ProductionOrderLine","RequirementSnapshot","ProductionCompletion","ConsumptionPosting","PurchaseOrder","PurchaseOrderLine","Receipt","WarehouseTransfer","MonthlyStockReconBatch" CASCADE; SET session_replication_role = DEFAULT;`);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.$disconnect();
    if (admin) {
      try { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await admin.end(); }
    }
    if (baseUrl) process.env.DATABASE_URL = baseUrl;
  });

  it("FF-STK-1·3: 세종만 올리거나 반영 완료를 눌러도 뉴앤뉴 예상재고가 그대로다", async () => {
    await upload("2026-12-20", [["W-SJ", 0], ["W-NN", 100], ["W-DIA", 0]]);
    const p = await postingFor(70, "2026-12-24");
    const before = await mrp();
    expect(before.projected).toBe(30);
    const res = await upload("2026-12-28", [["W-SJ", 0]]);
    expect(res).toMatchObject({ carriedRows: 2, olderWarehouses: [] });
    expect(await mrp()).toEqual(before);
    const { planning } = runtime.getM7();
    const batch = (await planning.exportDeductions("t"))!;
    await planning.confirmExport(batch.id, "t");
    expect((await db.consumptionPosting.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("CONFIRMED_IN_ECOUNT");
    expect(await mrp()).toEqual(before);
    await upload("2026-12-28", [["W-NN", 30]]);
    expect(await mrp()).toEqual(before);
  });

  it("FF-STK-8: 재고를 올린 뒤 늦게 입력한 차감은 내보내도 계속 빼고, 새 재고를 올리면 한 번만 반영한다", async () => {
    await upload("2026-12-20", [["W-SJ", 0], ["W-NN", 100]]);
    await postingFor(70, "2026-12-10");
    const before = await mrp();
    expect(before.projected).toBe(30);
    const { planning } = runtime.getM7();
    const batch = (await planning.exportDeductions("t"))!;
    expect(await mrp()).toEqual(before);
    await planning.confirmExport(batch.id, "t");
    await upload("2026-12-28", [["W-SJ", 0]]);
    expect(await mrp()).toEqual(before);
    expect(await upload("2026-12-28", [["W-NN", 30]])).toMatchObject({ pendingDeductionCount: 0 });
    expect(await mrp()).toEqual(before);
  });

  it("FF-STK-8: 창고이동 가용량에서도 내보내지 않은 차감을 뺀다", async () => {
    await upload("2026-12-20", [["W-SJ", 50], ["W-NN", 0]]);
    await postingFor(20, "2026-12-10", "PENDING_EXPORT", "W-SJ");
    expect((await mrp()).sejong).toBe(30);
    expect((await transfer(31)).status).toBe(409);
    expect((await transfer(30)).status).toBe(201);
  });

  it("FF-STK-8: 올린 창고에 내보내지 않은 차감이 있으면 건수를 알려 준다", async () => {
    await postingFor(70, "2026-12-10");
    expect(await upload("2026-12-20", [["W-SJ", 0]])).toMatchObject({ pendingDeductionCount: 0 });
    expect(await upload("2026-12-20", [["W-NN", 100]])).toMatchObject({ pendingDeductionCount: 1 });
  });

  describe("완제품 재고 파일 (ADR-006)", () => {
    beforeAll(async () => {
      await db.item.createMany({ data: [
        { ecountCode: "FG-1", name: "Wettrust VA", kind: "FINISHED" }, { ecountCode: "GD-1", name: "상품", kind: "GOODS" }, { ecountCode: "OLD", name: "구 자재", kind: "MATERIAL" },
      ] });
      const batch = await db.bomUploadBatch.create({ data: { fileName: "b.xlsx", fileSha256: "fgs-bom", fileBlobKey: "b", templateVersion: "v2", header: [], status: "VALIDATED", uploadedBy: "t" } });
      const version = await db.bomVersion.create({ data: {
        finishedItemId: "FG-1", versionNo: 1, status: "DRAFT", baseQty: 100, contentHash: "h", sourceDoc: "t", batchId: batch.id, createdBy: "t",
        lines: { create: { lineNo: "1", stage: "PRIMARY", materialItemId: "MAT", qtyPerBase: "100", unit: "EA" } },
      } });
      await db.bomVersion.update({ where: { id: version.id }, data: { status: "EFFECTIVE" } });
    });
    afterAll(async () => {
      await admin.query(`SET session_replication_role = replica; DELETE FROM "BomLine"; DELETE FROM "BomVersion"; DELETE FROM "BomUploadBatch"; SET session_replication_role = DEFAULT;`);
      await db.item.deleteMany({ where: { ecountCode: { in: ["FG-1", "GD-1", "OLD"] } } });
    });

    it("FF-FGS-1·2: 부자재가 없는 파일은 확인 전까지 저장하지 않고, 확인하면 반영한다", async () => {
      await upload("2026-12-20", [["W-SJ", 40]]);
      const rows: [string, number, string?][] = [["W-SJ", 5, "FG-1"], ["W-SJ", 6, "GD-1"]];
      const blocked = await post("2026-12-28", rows);
      expect(blocked).toMatchObject({ status: 409, json: { code: "NO_MATERIAL_STOCK", warehouses: [{ warehouse: "세종", finishedRows: 2, otherRows: 0 }] } });
      expect(await db.stockSnapshotImport.count()).toBe(1);
      expect((await post("2026-12-28", rows, true)).status).toBe(200);
      expect(await db.stockSnapshotImport.count()).toBe(2);
    });

    it("FF-FGS-1: 부자재가 하나라도 있거나, 이력으로만 남을 옛 자료는 막지 않는다", async () => {
      await upload("2026-12-28", [["W-SJ", 0], ["W-SJ", 5, "FG-1"]]);
      expect(await upload("2026-11-30", [["W-SJ", 5, "FG-1"]])).toMatchObject({ olderWarehouses: ["세종"] });
    });

    it("FF-FGS-3·4: 완제품은 매핑 목록에서 빼고, 직접 요청해도 매핑하지 않는다", async () => {
      await upload("2026-12-28", [["W-SJ", 1], ["W-SJ", 5, "FG-1"], ["W-SJ", 6, "GD-1"], ["W-SJ", 7, "OLD"]]);
      const unmatched = await import("@/app/api/m7/stock/unmatched/route");
      const list = await (await unmatched.GET(authed())).json();
      expect(list.unmatchedRows.map((r: { itemCode: string }) => r.itemCode)).toEqual(["OLD"]);
      expect(list.excludedFinishedCount).toBe(2);
      const map = (sourceItemCode: string, targetBomMaterialCode: string) =>
        unmatched.POST(authed({ method: "POST", body: JSON.stringify({ sourceItemCode, targetBomMaterialCode }) }));
      const refused = await map("FG-1", "MAT");
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ code: "FINISHED_SOURCE" });
      expect((await db.item.findUniqueOrThrow({ where: { ecountCode: "MAT" } })).rawNameAliases).toEqual([]);
      expect((await map("OLD", "MAT")).status).toBe(200);
      await db.item.update({ where: { ecountCode: "MAT" }, data: { rawNameAliases: [] } });
    });
  });

  it("월말 대조 화면에는 그 창고를 직접 올린 달만 준비된 것으로 알려 준다", async () => {
    await upload("2026-11-20", [["W-NN", 290]]);
    await upload("2026-11-30", [["W-NN", 300]]);
    await upload("2026-12-28", [["W-SJ", 5], ["W-SJ", 7, "MAT2"]]);
    const json = await (await reconRoute.GET(authed())).json();
    const codeOf = (wh: string) => json.manufacturers.find((m: { ecountWarehouseCode: string }) => m.ecountWarehouseCode === wh).code;
    // 12월 자료에 이어받은 뉴앤뉴 수량은 12월 재고로 치지 않는다
    expect(json.stockMonths[codeOf("W-NN")]).toEqual([{ yearMonth: "2026-11", asOf: "2026-11-30", rowCount: 1 }]);
    expect(json.stockMonths[codeOf("W-SJ")]).toEqual([{ yearMonth: "2026-12", asOf: "2026-12-28", rowCount: 2 }]);
  });

  it("화면에 창고별 기준일을 KST로 보여 주고, 올린 적 없는 창고는 비운다", async () => {
    await upload("2026-12-20", [["W-NN", 100]]);
    await upload("2026-12-28", [["W-SJ", 5]]);
    const json = await (await overviewRoute.GET(authed())).json();
    expect(Object.fromEntries(json.latestStock.warehouses.map((w: { name: string; asOf: string | null }) => [w.name, w.asOf])))
      .toEqual({ 세종: "2026-12-28", 뉴앤뉴: "2026-12-20", 다이아제약: null });
  });

  it("창고별 기준일이 없는 과거 자료는 파일 날짜를 모든 창고에 쓰고, 이어받아도 유지한다", async () => {
    await db.stockSnapshotImport.create({ data: {
      fileSha256: "legacy", asOf: new Date("2026-12-20T14:59:59Z"), importedBy: "t",
      rows: { create: [{ warehouseCode: "W-NN", itemCode: "MAT", qty: "100" }, { warehouseCode: "W-SJ", itemCode: "MAT", qty: "0" }] },
    } });
    await postingFor(70, "2026-12-24");
    expect((await mrp()).projected).toBe(30);
    await upload("2026-12-28", [["W-SJ", 0]]);
    expect((await mrp()).projected).toBe(30);
  });

  it("FF-STK-2: 입고 확인은 재고 단위로 환산해 더하고, 미확인 입고는 빼고, 새 재고에 두 번 더하지 않는다", async () => {
    await upload("2026-12-20", [["W-SJ", 0], ["W-NN", 100]]);
    await postingFor(10, "2026-12-19", "EXPORTED"); // 기준일 이전: 이미 반영
    const receive = await consigned(nn, 2, 10);
    const supply = async () => { const m = await mrp(); return m.projected + (await openQty()); };
    const openQty = async () => (await new (await import("@/modules/m7/planning-app/infra/open-purchases-prisma")).PrismaOpenPurchasePort().listOpen()).reduce((s, o) => s + o.openQty.toNumber(), 0);
    expect(await supply()).toBe(120);
    const buy = (await mrp()).buy;
    await receive(2, "2026-12-26");
    expect(await openQty()).toBe(0);
    expect(await mrp()).toMatchObject({ projected: 120, buy });
    await receive(5, "2026-12-26", "RECEIPT", "PENDING");
    expect((await mrp()).projected).toBe(120);
    await receive(1, "2026-12-27", "RETURN");
    expect((await mrp()).projected).toBe(110);
    await upload("2026-12-28", [["W-NN", 110]]);
    expect((await mrp()).projected).toBe(110);
  });

  it("창고이동 가용량이 MRP의 세종 가용재고와 같다", async () => {
    await upload("2026-12-20", [["W-SJ", 30], ["W-NN", 0]]);
    await postingFor(1, "2026-12-01");
    await (await consigned(sejong, 50))(50, "2026-12-26");
    expect((await mrp()).sejong).toBe(80);
    const over = await transfer(81);
    expect(over.status).toBe(409);
    expect(await over.json()).toMatchObject({ availableQty: 80 });
    expect((await transfer(80)).status).toBe(201);
    expect((await mrp()).sejong).toBe(0);
    expect((await transfer(1)).status).toBe(409);
  });

  it("더 오래된 창고 자료는 현재고에 쓰지 않고 이력으로 남겨 월말 대조에 쓴다", async () => {
    await upload("2026-12-28", [["W-NN", 500]]);
    const res = await upload("2026-11-30", [["W-NN", 300], ["W-SJ", 7]]);
    expect(res).toMatchObject({ olderWarehouses: ["뉴앤뉴"], importedRows: 1, warehouses: ["W-SJ"] });
    const latest = await runtime.getM7().planning.calculateMrp();
    const { readLatestStock } = await import("@/modules/m7/planning-app/infra/prisma");
    const stock = (await readLatestStock(db))!;
    expect(latest.asOfStockId).toBe(stock.id);
    expect(Object.fromEntries(stock.rows.map((r) => [r.warehouseCode, r.qty.toNumber()]))).toEqual({ "W-NN": 500, "W-SJ": 7 });
    expect((await upload("2026-11-30", [["W-NN", 300], ["W-SJ", 7]])).duplicate).toBe(true);

    const recon = async (yearMonth: string) => {
      const form = new FormData();
      const bytes = await writeWorkbook([{ name: "월말재고", header: ["품목코드", "기말재고"], rows: [["MAT", 300]] }]);
      form.set("file", new File([new Uint8Array(bytes)], "m.xlsx"));
      form.set("manufacturerCode", "NEWNNEW");
      form.set("yearMonth", yearMonth);
      return (await reconRoute.POST(authed({ method: "POST", body: form }))).json();
    };
    expect(await recon("2026-11")).toMatchObject({ batch: { lines: [{ ecountQty: "300", diffQty: "0" }] } });
    // 정정한 11월 파일을 다시 올리면 나중 것을 쓴다
    await upload("2026-11-30", [["W-NN", 290]]);
    expect(await recon("2026-11")).toMatchObject({ batch: { lines: [{ ecountQty: "290", diffQty: "10" }] } });
  });

  it("이어받은 지난달 재고는 이번 달 월말 재고로 쓰지 않는다", async () => {
    await upload("2026-11-30", [["W-NN", 300], ["W-SJ", 1]]);
    await upload("2026-12-28", [["W-SJ", 2]]);
    const form = new FormData();
    const bytes = await writeWorkbook([{ name: "월말재고", header: ["품목코드", "기말재고"], rows: [["MAT", 300]] }]);
    form.set("file", new File([new Uint8Array(bytes)], "m.xlsx"));
    form.set("manufacturerCode", "NEWNNEW");
    form.set("yearMonth", "2026-12");
    expect(await (await reconRoute.POST(authed({ method: "POST", body: form }))).json()).toMatchObject({ code: "NO_SNAPSHOT_FOR_MONTH" });
  });

  it("다른 창고 재고를 올려도 같은 월말 재고표를 중복으로 알아본다", async () => {
    const bytes = await writeWorkbook([{ name: "월말재고", header: ["품목코드", "기말재고"], rows: [["MAT", 300]] }]);
    const recon = async () => {
      const form = new FormData();
      form.set("file", new File([new Uint8Array(bytes)], "m.xlsx"));
      form.set("manufacturerCode", "NEWNNEW");
      form.set("yearMonth", "2026-12");
      return (await reconRoute.POST(authed({ method: "POST", body: form }))).json();
    };
    await upload("2026-12-27", [["W-NN", 300]]);
    expect(await recon()).toMatchObject({ duplicate: false });
    await upload("2026-12-28", [["W-SJ", 2]]);
    expect(await recon()).toMatchObject({ duplicate: true });
  });
});
