import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";

const baseUrl = process.env.DATABASE_URL;
const schema = `m7_intake_${process.pid}`;

describe.skipIf(!baseUrl)("M7 고객 발주요청서 접수 → 생산발주 전환 (docs/specs/m7-order-intake.md)", () => {
  let db: PrismaClient;
  let admin: pg.Client;
  let parsePdfRoute: typeof import("@/app/api/m7/production-orders/parse-pdf/route");
  let ordersRoute: typeof import("@/app/api/m7/customer-orders/route");
  let convertRoute: typeof import("@/app/api/m7/customer-orders/[id]/convert/route");
  let cookie: string;
  let mfrId: string;
  let stockId: string;

  const authed = (url: string, init: RequestInit = {}) =>
    new Request(url, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        cookie,
      },
    });

  beforeAll(async () => {
    const url = new URL(baseUrl!);
    url.searchParams.set("schema", schema);
    admin = new pg.Client({ connectionString: baseUrl });
    await admin.connect();
    execFileSync(
      process.execPath,
      [join(process.cwd(), "node_modules/prisma/build/index.js"), "db", "push", "--skip-generate"],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" }
    );
    await admin.query(`SET search_path TO "${schema}"`);
    await admin.query(readFileSync(join(process.cwd(), "prisma/sql/m7_constraints.sql"), "utf8"));

    process.env.DATABASE_URL = url.toString();
    ({ prisma: db } = await import("@/lib/prisma"));
    [parsePdfRoute, ordersRoute, convertRoute] = await Promise.all([
      import("@/app/api/m7/production-orders/parse-pdf/route"),
      import("@/app/api/m7/customer-orders/route"),
      import("@/app/api/m7/customer-orders/[id]/convert/route"),
    ]);

    vi.stubEnv("M7_USERS", "intake-tester:test-only:MASTER");
    cookie = `${M7_SESSION_COOKIE}=${createM7SessionToken("intake-tester", "MASTER")}`;

    // Seed manufacturer + supply rule + stock snapshot + KR VA items & EFFECTIVE BOMs
    const mfr = await db.manufacturer.create({
      data: { code: "NEWNNEW", name: "뉴앤뉴", kind: "CONTRACT", ecountWarehouseCode: "W-NN", active: true },
    });
    mfrId = mfr.id;

    await db.supplyRuleSet.create({
      data: {
        manufacturerId: mfr.id,
        versionNo: 1,
        status: "EFFECTIVE",
        effectiveAt: new Date("2026-01-01T00:00:00Z"),
        defaultType: "WT_CONSIGNED",
        sourceDoc: "seed",
        createdBy: "intake-tester",
      },
    });

    const stock = await db.stockSnapshotImport.create({
      data: { fileSha256: "seed-stock-sha", asOf: new Date("2026-12-18T00:00:00Z"), importedBy: "intake-tester" },
    });
    stockId = stock.id;

    await db.item.createMany({
      data: [
        { ecountCode: "MKRIA00601A0", ecountItemCode: "MKRIA00601A0", kind: "FINISHED", category: "제품", name: "INCLEAR VA", spec: "6PCS", unit: "EA", stockUnit: "EA", isActive: true },
        { ecountCode: "MKRIA01201A0", ecountItemCode: "MKRIA01201A0", kind: "FINISHED", category: "제품", name: "INCLEAR VA", spec: "12PCS", unit: "EA", stockUnit: "EA", isActive: true },
        { ecountCode: "MKRIA_NOBOM", ecountItemCode: "MKRIA_NOBOM", kind: "FINISHED", category: "제품", name: "INCLEAR VA NOBOM", spec: "3PCS", unit: "EA", stockUnit: "EA", isActive: true },
        { ecountCode: "WT0001", ecountItemCode: "WT0001", kind: "MATERIAL", category: "원재료", name: "어플리케이터 용기", spec: "EA", unit: "EA", stockUnit: "EA", isActive: true },
      ],
    });

    const batch = await db.bomUploadBatch.create({
      data: {
        fileName: "seed.xlsx",
        fileSha256: "seed-bom-sha",
        fileBlobKey: "seed/seed.xlsx",
        templateVersion: "v2",
        header: [],
        status: "VALIDATED",
        uploadedBy: "intake-tester",
      },
    });

    for (const fg of [
      { code: "MKRIA00601A0", baseQty: 96, qty: 576 },
      { code: "MKRIA01201A0", baseQty: 48, qty: 576 },
    ]) {
      const bv = await db.bomVersion.create({
        data: {
          finishedItemId: fg.code,
          versionNo: 1,
          status: "DRAFT",
          baseQty: fg.baseQty,
          sourceDoc: "seed",
          contentHash: `hash-${fg.code}`,
          batch: { connect: { id: batch.id } },
          createdBy: "intake-tester",
          lines: {
            create: [
              {
                lineNo: "3.1",
                stage: "PRIMARY",
                materialItemId: "WT0001",
                qtyPerBase: fg.qty,
                unit: "EA",
                lossRatePct: 0,
              },
            ],
          },
        },
      });
      await db.bomVersion.update({
        where: { id: bv.id },
        data: { status: "EFFECTIVE", effectiveAt: new Date("2026-01-01T00:00:00Z") },
      });
    }
  }, 60_000);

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
  });

  it("Fitness: 노블스 실제 PDF 접수(2행·10,368EA·89,856PCS·156CT) → 생산발주 원스텝 전환(확정+MRP) 및 중복 접수 차단(409)", async () => {
    const pdfPath = join(process.cwd(), "fixtures/m7/노블스_발주요청서_인클리어VA_231212.pdf");
    const pdfBytes = readFileSync(pdfPath);
    const form = new FormData();
    form.append("file", new File([pdfBytes], "노블스_발주요청서_인클리어VA_231212.pdf", { type: "application/pdf" }));

    const parseRes = await parsePdfRoute.POST(
      authed("http://localhost/api/m7/production-orders/parse-pdf", { method: "POST", body: form })
    );
    expect(parseRes.status).toBe(200);
    const parsed = await parseRes.json();

    expect(parsed.orderNo).toBe("novels-23-1212-01");
    expect(parsed.dueDate).toBe("2024-02-06");
    expect(parsed.lines).toHaveLength(2);
    const sumEa = parsed.lines.reduce((s: number, l: { orderQty: number }) => s + l.orderQty, 0);
    const sumPcs = parsed.lines.reduce((s: number, l: { pcs: number | null }) => s + (l.pcs ?? 0), 0);
    const sumCt = parsed.lines.reduce((s: number, l: { ct: number | null }) => s + (l.ct ?? 0), 0);
    expect(sumEa).toBe(10368);
    expect(sumPcs).toBe(89856);
    expect(sumCt).toBe(156);

    const createPayload = {
      orderNo: parsed.orderNo,
      customerName: parsed.customerName,
      businessNo: parsed.businessNo,
      orderDate: parsed.orderDate,
      dueDate: parsed.dueDate,
      deliveryLocation: parsed.deliveryLocation,
      note: parsed.note,
      fileName: parsed.fileName,
      fileSha256: parsed.fileSha256,
      lines: parsed.lines.map((l: {
        lineNo: number;
        rawName: string;
        spec: string;
        pcs: number | null;
        ea: number | null;
        ct: number | null;
        needsQtyReview: boolean;
        qtyWarning: string | null;
        finishedItemCode: string;
        matched: boolean;
        matchReason: string;
      }) => ({
        lineNo: l.lineNo,
        rawName: l.rawName,
        spec: l.spec,
        pcsQty: l.pcs,
        eaQty: l.ea,
        ctQty: l.ct,
        needsQtyReview: l.needsQtyReview,
        qtyWarning: l.qtyWarning,
        finishedItemCode: l.finishedItemCode,
        matched: l.matched,
        matchReason: l.matchReason,
      })),
    };

    const createRes = await ordersRoute.POST(
      authed("http://localhost/api/m7/customer-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(createPayload),
      })
    );
    expect(createRes.status).toBe(201);
    const createdOrder = await createRes.json();
    expect(createdOrder.status).toBe("RECEIVED");
    expect(createdOrder.receivedBy).toBe("intake-tester");

    // Duplicate by sha256 -> 409 DUPLICATE_ORDER
    const dupShaRes = await ordersRoute.POST(
      authed("http://localhost/api/m7/customer-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...createPayload, orderNo: "novels-different-no" }),
      })
    );
    expect(dupShaRes.status).toBe(409);
    expect((await dupShaRes.json()).code).toBe("DUPLICATE_ORDER");

    // Duplicate by (customerName, orderNo) -> 409 DUPLICATE_ORDER
    const dupKeyRes = await ordersRoute.POST(
      authed("http://localhost/api/m7/customer-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...createPayload, fileSha256: "other-sha256-value" }),
      })
    );
    expect(dupKeyRes.status).toBe(409);
    expect((await dupKeyRes.json()).code).toBe("DUPLICATE_ORDER");

    // Convert atomically to ProductionOrder + snapshots + MRP
    const convRes = await convertRoute.POST(
      authed(`http://localhost/api/m7/customer-orders/${createdOrder.id}/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manufacturerId: mfrId }),
      }),
      { params: Promise.resolve({ id: createdOrder.id }) }
    );
    expect(convRes.status).toBe(201);
    const convJson = await convRes.json();
    expect(convJson.customerOrder.status).toBe("CONVERTED");
    expect(convJson.customerOrder.convertedBy).toBe("intake-tester");
    expect(convJson.customerOrder.productionOrderId).toBe(convJson.productionOrder.id);
    expect(convJson.mrpRunId).toBeTruthy();

    const poSum = convJson.productionOrder.lines.reduce(
      (s: number, l: { orderQty: number }) => s + l.orderQty,
      0
    );
    expect(poSum).toBe(10368);
    expect(convJson.productionOrder.lines.every((l: { status: string }) => l.status === "CONFIRMED")).toBe(true);

    // Re-converting already CONVERTED order -> 409 ALREADY_CONVERTED
    const reconvRes = await convertRoute.POST(
      authed(`http://localhost/api/m7/customer-orders/${createdOrder.id}/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manufacturerId: mfrId }),
      }),
      { params: Promise.resolve({ id: createdOrder.id }) }
    );
    expect(reconvRes.status).toBe(409);
    expect((await reconvRes.json()).code).toBe("ALREADY_CONVERTED");
  });

  it("실패 케이스: 미매칭 품목 · EFFECTIVE BOM 누락 · EA 누락(PCS 대입 금지)은 전환을 차단한다", async () => {
    // 1) Unmatched item
    const unmatchedOrder = await db.customerOrder.create({
      data: {
        orderNo: "ERR-UNMATCHED-01",
        customerName: "테스트고객",
        dueDate: new Date("2026-12-31T00:00:00Z"),
        fileSha256: "sha-unmatched-01",
        receivedBy: "intake-tester",
        lines: {
          create: [{ lineNo: 1, rawName: "미등록 제품", eaQty: 100, needsQtyReview: false, finishedItemCode: null }],
        },
      },
    });
    const r1 = await convertRoute.POST(
      authed(`http://localhost/api/m7/customer-orders/${unmatchedOrder.id}/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manufacturerId: mfrId }),
      }),
      { params: Promise.resolve({ id: unmatchedOrder.id }) }
    );
    expect(r1.status).toBe(400);
    expect((await r1.json()).code).toBe("UNMATCHED_ITEMS");

    // 2) Missing EFFECTIVE BOM
    const noBomOrder = await db.customerOrder.create({
      data: {
        orderNo: "ERR-NOBOM-01",
        customerName: "테스트고객",
        dueDate: new Date("2026-12-31T00:00:00Z"),
        fileSha256: "sha-nobom-01",
        receivedBy: "intake-tester",
        lines: {
          create: [{ lineNo: 1, rawName: "INCLEAR VA NOBOM", eaQty: 100, needsQtyReview: false, finishedItemCode: "MKRIA_NOBOM", matched: true }],
        },
      },
    });
    const r2 = await convertRoute.POST(
      authed(`http://localhost/api/m7/customer-orders/${noBomOrder.id}/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manufacturerId: mfrId }),
      }),
      { params: Promise.resolve({ id: noBomOrder.id }) }
    );
    expect(r2.status).toBe(400);
    const j2 = await r2.json();
    expect(j2.code).toBe("MISSING_EFFECTIVE_BOM");
    expect(j2.missingBoms).toContain("MKRIA_NOBOM");

    // 3) Missing EA (PCS present) -> NEVER substitute PCS!
    const pcsOnlyOrder = await db.customerOrder.create({
      data: {
        orderNo: "ERR-PCSONLY-01",
        customerName: "테스트고객",
        dueDate: new Date("2026-12-31T00:00:00Z"),
        fileSha256: "sha-pcsonly-01",
        receivedBy: "intake-tester",
        lines: {
          create: [{ lineNo: 1, rawName: "INCLEAR VA", spec: "6pcs", pcsQty: 34560, eaQty: null, needsQtyReview: true, finishedItemCode: "MKRIA00601A0", matched: true }],
        },
      },
    });
    const r3 = await convertRoute.POST(
      authed(`http://localhost/api/m7/customer-orders/${pcsOnlyOrder.id}/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manufacturerId: mfrId }),
      }),
      { params: Promise.resolve({ id: pcsOnlyOrder.id }) }
    );
    expect(r3.status).toBe(400);
    expect((await r3.json()).code).toBe("INVALID_EA_QTY");
  });

  it("동시성: 같은 주문에 동시 전환 요청 시 단 1건만 성공(201)하고 나머지는 409 ALREADY_CONVERTED", async () => {
    const raceOrder = await db.customerOrder.create({
      data: {
        orderNo: "RACE-ORDER-01",
        customerName: "동시성고객",
        dueDate: new Date("2026-12-31T00:00:00Z"),
        fileSha256: "sha-race-01",
        receivedBy: "intake-tester",
        lines: {
          create: [{ lineNo: 1, rawName: "INCLEAR VA", spec: "6pcs", eaQty: 960, needsQtyReview: false, finishedItemCode: "MKRIA00601A0", matched: true }],
        },
      },
    });

    const callConvert = () =>
      convertRoute.POST(
        authed(`http://localhost/api/m7/customer-orders/${raceOrder.id}/convert`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ manufacturerId: mfrId }),
        }),
        { params: Promise.resolve({ id: raceOrder.id }) }
      );

    const [resA, resB] = await Promise.all([callConvert(), callConvert()]);
    expect([resA.status, resB.status].sort()).toEqual([201, 409]);
    expect(await db.productionOrder.count({ where: { orderNo: "RACE-ORDER-01" } })).toBe(1);
  });

  it("원자성: 전환 중 MRP 저장 실패 시 주문은 RECEIVED 유지, 생산발주·스냅숏·MRP 부분 생성 0건", async () => {
    const rollbackOrder = await db.customerOrder.create({
      data: {
        orderNo: "ROLLBACK-ORDER-01",
        customerName: "롤백고객",
        dueDate: new Date("2026-12-31T00:00:00Z"),
        fileSha256: "sha-rollback-01",
        receivedBy: "intake-tester",
        lines: {
          create: [{ lineNo: 1, rawName: "INCLEAR VA", spec: "6pcs", eaQty: 960, needsQtyReview: false, finishedItemCode: "MKRIA00601A0", matched: true }],
        },
      },
    });

    const mrpBefore = await db.mrpRun.count();
    await admin.query(`ALTER TABLE "MrpRun" ADD CONSTRAINT "mrp_intake_rollback_test" CHECK ("asOfStockId" <> '${stockId}') NOT VALID`);
    try {
      const res = await convertRoute.POST(
        authed(`http://localhost/api/m7/customer-orders/${rollbackOrder.id}/convert`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ manufacturerId: mfrId }),
        }),
        { params: Promise.resolve({ id: rollbackOrder.id }) }
      );
      expect(res.status).toBe(500);
    } finally {
      await admin.query(`ALTER TABLE "MrpRun" DROP CONSTRAINT IF EXISTS "mrp_intake_rollback_test"`);
    }

    const reloaded = await db.customerOrder.findUniqueOrThrow({ where: { id: rollbackOrder.id } });
    expect(reloaded.status).toBe("RECEIVED");
    expect(reloaded.productionOrderId).toBeNull();
    expect(await db.productionOrder.count({ where: { orderNo: "ROLLBACK-ORDER-01" } })).toBe(0);
    expect(await db.mrpRun.count()).toBe(mrpBefore);
  });
});
