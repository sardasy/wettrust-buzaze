import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";
import { readWorkbook, writeWorkbook } from "@/modules/m7/excel-io";

const baseUrl = process.env.DATABASE_URL;
const ledgerPath = process.env.MONTHLY_ORDER_LEDGER_PATH;
const schema = `m7_monthly_orders_${process.pid}`;

describe.skipIf(!baseUrl)("월별 수주 PostgreSQL 인수 검증", () => {
  let db: PrismaClient;
  let admin: pg.Client;
  let route: typeof import("@/app/api/m7/monthly-orders/route");
  let cookie: string;

  beforeAll(async () => {
    const url = new URL(baseUrl!);
    url.searchParams.set("schema", schema);
    admin = new pg.Client({ connectionString: baseUrl });
    await admin.connect();
    execFileSync(process.execPath, [join(process.cwd(), "node_modules/prisma/build/index.js"), "db", "push", "--skip-generate"],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" });
    process.env.DATABASE_URL = url.toString();
    vi.stubEnv("M7_USERS", "monthly:test-only:MASTER");
    cookie = `${M7_SESSION_COOKIE}=${createM7SessionToken("monthly", "MASTER")}`;
    ({ prisma: db } = await import("@/lib/prisma"));
    route = await import("@/app/api/m7/monthly-orders/route");
  }, 40_000);

  afterAll(async () => {
    await db?.$disconnect();
    if (admin) {
      try { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { await admin.end(); }
    }
    vi.unstubAllEnvs();
    process.env.DATABASE_URL = baseUrl;
  });

  const post = (action: string, fields: object) => route.POST(new Request("http://localhost", {
    method: "POST", headers: { cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ action, reason: "인수 검증", ...fields }),
  }));
  const get = (params: string) => route.GET(new Request(`http://localhost/api/m7/monthly-orders?${params}`, { headers: { cookie } }));
  const view = async (month: string, rest = "") => (await get(`month=${month}${rest}`)).json();
  async function upload(file: Uint8Array, month: string, previewToken?: string) {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(file)], "월별대장.xlsx"));
    form.set("month", month);
    if (previewToken) {
      form.set("action", "import");
      form.set("previewToken", previewToken);
    }
    return route.POST(new Request("http://localhost", { method: "POST", body: form, headers: { cookie } }));
  }

  const rowId = (id: string) => `order:${id}`;

  it("월 지정·취소·중복·이월을 구분하고 동시 이월 요청과 마감 스냅숏을 보호한다", async () => {
    expect((await route.GET(new Request("http://localhost?month=2095-04"))).status).toBe(401);
    const order = await db.customerOrder.create({ data: {
      orderNo: "MONTHLY-ORDER", customerName: "검수 업체", ecountCustomerCode: "QA001",
      dueDate: new Date("2095-04-01"), fileSha256: "MONTHLY-ORDER", receivedBy: "monthly",
      lines: { create: [1, 2, 3].map((lineNo) => ({ lineNo, rawName: "검수품목", eaQty: 100, finishedItemCode: "QA-ITEM" })) },
    }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    const [first, second, third] = order.lines.map((line) => rowId(line.id));
    expect((await view("unassigned")).summary.includedCount).toBeGreaterThanOrEqual(3);
    for (const id of [first, second, third]) {
      expect((await post("schedule", { rowId: id, plannedDate: "2095-03-18", designatedMonth: "2095-04" })).status).toBe(200);
    }
    expect((await view("2095-03")).rows).toHaveLength(0);
    expect((await post("duplicate", { rowId: second, target: second })).status).toBe(400);
    expect((await post("duplicate", { rowId: second, target: first })).status).toBe(200);
    expect((await post("cancel", { rowId: third })).status).toBe(200);
    const responses = await Promise.all([1, 2].map(() => post("carry", { rowId: first, target: "2095-05" })));
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(await db.monthlyOrderEvent.count({ where: { rowId: first, action: "carry" } })).toBe(1);
    const april = await view("2095-04");
    expect(april.summary).toMatchObject({ includedCount: 0, excludedCount: 3, units: { EA: { excludedQty: 300 } } });
    expect(april.rows.map((row: { exclusion: string }) => row.exclusion).sort()).toEqual(["CANCEL", "CARRY", "DUPLICATE"]);
    expect((await view("2095-05")).summary.includedCount).toBe(1);
    expect((await post("close", { month: "2095-05" })).status).toBe(200);
    expect((await post("restore", { rowId: first })).status).toBe(409);
    expect((await view("2095-05")).rows[0]).toMatchObject({ shipStatus: "UNVERIFIED", proofs: [] });
    expect((await post("reopen", { month: "2095-05" })).status).toBe(200);
    expect((await post("restore", { rowId: first })).status).toBe(200);
    expect((await post("restore", { rowId: second })).status).toBe(200);
    expect((await post("schedule", { rowId: first, designatedMonth: null })).status).toBe(200);
    expect((await view("2095-03")).rows).toHaveLength(1);

    const batch = await db.shipmentReportBatch.create({ data: { fileName: "검수 출하.xlsx", fileSha256: "MONTHLY-SHIP", manufacturerCode: "QA", uploadedBy: "monthly" } });
    const shipment = async (lineNo: number, qty: number, ecountItemCode = "QA-ITEM") => db.shipmentLine.create({ data: {
      batchId: batch.id, lineNo, sourceKey: `MONTHLY-SHIP-${lineNo}`, shipDate: new Date("2095-03-18"),
      customerCode: "QA001", customerName: "검수 업체", rawItemName: "검수품목", ecountItemCode,
      matched: true, qty, unit: "EA", warehouseCode: "QA", lotNo: "QA-LOT",
    } });
    const [one, two, wrong] = await Promise.all([shipment(1, 40), shipment(2, 60), shipment(3, 100, "WRONG")]);
    expect((await post("shipment", { rowId: first, target: wrong.id })).status).toBe(400);
    expect((await post("close", { month: "2095-03" })).status).toBe(200);
    expect((await post("shipment", { rowId: first, target: one.id })).status).toBe(200);
    expect((await post("shipment", { rowId: second, target: one.id })).status).toBe(409);
    expect((await view("2095-03")).rows[0]).toMatchObject({ shipStatus: "PARTIAL" });
    expect((await post("shipment", { rowId: first, target: two.id })).status).toBe(200);
    expect((await view("2095-03")).rows[0]).toMatchObject({ shipStatus: "SHIPPED" });
    const closed = await db.monthlyOrderClose.findUniqueOrThrow({ where: { month_version: { month: "2095-03", version: 1 } } });
    expect(closed.summary).toMatchObject({ unverifiedCount: 1 });
    expect((await post("removeShipment", { rowId: first, target: two.id })).status).toBe(200);
    expect((await view("2095-03")).rows[0]).toMatchObject({ shipStatus: "PARTIAL" });
    const unchanged = await db.customerOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(unchanged.dueDate.toISOString()).toBe("2095-04-01T00:00:00.000Z");
  });

  it("원본과 차이가 있는 달은 마감을 막고 같은 원본의 반복 반영을 멱등 처리한다", async () => {
    const workbook = (expectedQty: number) => writeWorkbook([
      { name: "수주대장", header: ["제목"], rows: [[null], [null], [null], [null],
        ["출고예정일", "출고일", "제조소", "지역", "업체", "품목코드", "제품명", "수량", "월 지정", "집계 제외", "원본 위치", "확인 항목"],
        ["2080-12-10", null, "CIT", "국내", "검수", "M01", "품목", 100, null, null, "2080-12 7행", null]] },
      { name: "월관리", header: ["제목"], rows: [[null], [null], ["월", "원본 파일 행 합계"], ["2080-12", expectedQty]] },
    ]);
    const mismatched = await workbook(101);
    const invalid = await (await upload(mismatched, "2080-12")).json();
    expect(invalid).toMatchObject({ errors: [], summary: { difference: -1 } });
    expect((await upload(mismatched, "2080-12", invalid.previewToken)).status).toBe(409);
    const file = await workbook(100);
    const preview = await (await upload(file, "2080-12")).json();
    expect((await upload(file, "2080-12", "invalid")).status).toBe(409);
    expect((await upload(file, "2080-12", preview.previewToken)).status).toBe(200);
    expect((await upload(file, "2080-12", preview.previewToken).then((res) => res.json())).duplicate).toBe(true);
    const id = preview.rows[0].id;
    const order = await db.customerOrder.create({ data: {
      orderNo: "LEDGER-LINK", customerName: "검수", dueDate: new Date("2080-12-12"), fileSha256: "LEDGER-LINK",
      receivedBy: "monthly", lines: { create: { lineNo: 1, rawName: "품목", eaQty: 100, finishedItemCode: "M01" } },
    }, include: { lines: true } });
    const target = rowId(order.lines[0].id);
    expect((await post("linkOrder", { rowId: id, target })).status).toBe(400);
    expect((await post("linkOrder", { rowId: id, target, unitConfirmed: true })).status).toBe(200);
    const linked = await view("2080-12");
    expect(linked.rows).toHaveLength(1);
    expect(linked.rows[0]).toMatchObject({ orderNo: "LEDGER-LINK", qty: 100, unit: "개" });
    expect((await view("unassigned")).rows.some((row: { id: string }) => row.id === target)).toBe(false);

    // Changing a linked order's source quantity leaves the imported baseline intact.
    await db.customerOrderLine.update({ where: { id: order.lines[0].id }, data: { eaQty: 101 } });
    expect((await view("2080-12")).summary.difference).toBe(1);
    expect((await post("close", { month: "2080-12" })).status).toBe(409);
  });

  it.skipIf(!ledgerPath)("첨부 대장 2026-12 원본을 API로 반영하고 조회·엑셀·마감 19행 대조", async () => {
    const bytes = readFileSync(ledgerPath!);
    const previewResponse = await upload(bytes, "2026-12");
    expect(previewResponse.status).toBe(200);
    const preview = await previewResponse.json();
    expect(preview).toMatchObject({
      errors: [], summary: { includedCount: 19, excludedCount: 0, expectedQty: 1793596, difference: 0, units: { "개": { includedQty: 1793596, excludedQty: 0 } } },
    });
    expect((await upload(bytes, "2026-12", preview.previewToken)).status).toBe(200);
    const actual = await view("2026-12");
    expect(actual.rows).toHaveLength(19);
    expect(actual.rows.every((row: { manufacturer: string; unit: string; shipStatus: string }) =>
      row.manufacturer === "CIT" && row.unit === "개" && row.shipStatus === "UNVERIFIED")).toBe(true);
    for (const [region, count, qty] of [["국내", 8, 443356], ["일본", 7, 435360], ["베트남", 2, 691200], ["중국", 2, 223680]] as const) {
      const filtered = await view("2026-12", `&region=${encodeURIComponent(region)}`);
      expect(filtered.summary).toMatchObject({ includedCount: count, units: { "개": { includedQty: qty } } });
      const exported = await get(`month=2026-12&region=${encodeURIComponent(region)}&export=xlsx`);
      const workbook = await readWorkbook(new Uint8Array(await exported.arrayBuffer()));
      expect(workbook["월별 수주"].rows).toHaveLength(count);
      expect(workbook["월별 수주"].rows.reduce((sum, row) => sum + Number(row.cells[7]), 0)).toBe(qty);
    }
    expect((await post("close", { month: "2026-12" })).status).toBe(200);
    const closed = await view("2026-12");
    expect(closed).toMatchObject({ closedVersion: 1, unverifiedCount: 19, summary: { difference: 0, includedCount: 19 } });
    expect(await db.monthlyOrderShipment.count()).toBe(1); // synthetic evidence only
    expect(closed.rows.every((row: { proofs: unknown[] }) => row.proofs.length === 0)).toBe(true);
  });
});
