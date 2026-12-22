import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";
import { parseEcountTraceKey } from "@/modules/m7/release";
import { RETURNS_EXCLUDED_NOTE } from "@/modules/m7/ecount-recon";

const baseUrl = process.env.M7_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const schema = `wp07_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

async function makeXlsxFile(sheetName: string, rows: unknown[][], fileName: string) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  for (const r of rows) ws.addRow(r);
  const buf = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
  return new File([buf], fileName, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

describe.skipIf(!baseUrl)("WP-07 출하 조회 · LOT별 출하량 · ECOUNT 판매전표 대사 PostgreSQL 통합 테스트", () => {
  let db: PrismaClient;
  let admin: pg.Client;
  let shipmentsRoute: typeof import("@/app/api/m7/shipments/route");
  let shipmentsExportRoute: typeof import("@/app/api/m7/shipments/[id]/export/route");
  let summaryRoute: typeof import("@/app/api/m7/shipments/summary/route");
  let salesReconRoute: typeof import("@/app/api/m7/sales-recon/route");

  const authed = (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set(
      "cookie",
      `${M7_SESSION_COOKIE}=${createM7SessionToken("wp07-master", "MASTER")}`
    );
    return new Request(url, { ...init, headers });
  };

  beforeAll(async () => {
    const url = new URL(baseUrl!);
    url.searchParams.set("schema", schema);

    admin = new pg.Client({ connectionString: baseUrl });
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schema}"`);

    const env = { ...process.env, DATABASE_URL: url.toString() };
    const prismaCli = join(process.cwd(), "node_modules", "prisma", "build", "index.js");
    execFileSync(process.execPath, [prismaCli, "db", "push", "--skip-generate"], {
      env,
      stdio: "pipe",
    });

    await admin.query(`SET search_path TO "${schema}"`);
    await admin.query(
      readFileSync(join(process.cwd(), "prisma", "sql", "m7_constraints.sql"), "utf8")
    );

    vi.resetModules();
    vi.stubEnv("DATABASE_URL", url.toString());
    vi.stubEnv("M7_USERS", "wp07-master:secret:MASTER");

    const prismaMod = await import("@/lib/prisma");
    db = prismaMod.prisma;

    [shipmentsRoute, shipmentsExportRoute, summaryRoute, salesReconRoute] =
      await Promise.all([
        import("@/app/api/m7/shipments/route"),
        import("@/app/api/m7/shipments/[id]/export/route"),
        import("@/app/api/m7/shipments/summary/route"),
        import("@/app/api/m7/sales-recon/route"),
      ]);

    await db.manufacturer.create({
      data: {
        code: "DIA",
        name: "다이아",
        kind: "CONTRACT",
        ecountWarehouseCode: "W-DIA",
        active: true,
      },
    });
    await db.item.create({
      data: {
        ecountCode: "MKRIA00601A0",
        ecountItemCode: "MKRIA00601A0",
        name: "INCLEAR VA 6P",
        spec: "6PCS",
        category: "FINISHED",
        stockUnit: "EA",
        defaultUnitPrice: "1000",
      },
    });
    await db.vendor.create({
      data: {
        name: "노블스",
        legalName: "㈜노블스",
        aliases: ["(주)노블스"],
        businessRegNo: "424-88-01732",
        businessRegNoDigits: "4248801732",
        ecountVendorCode: "4248801732",
        taxType: "TAXABLE",
      },
    });

    // Pre-release LOT-WP07-1 with valid prior release notice (before 2026-12-21)
    const lot = await db.lot.create({
      data: {
        manufacturerCode: "DIA",
        itemCode: "MKRIA00601A0",
        rawLotNo: "LOT-WP07-1",
        normalizedLotNo: "LOT-WP07-1",
        createdBy: "wp07-master",
      },
    });
    const ev = await db.lotEvidence.create({
      data: {
        lotId: lot.id,
        evidenceType: "COA",
        fileName: "COA_WP07.pdf",
        fileSha256: "a".repeat(64),
        fileSize: 64,
        storagePath: "/nas/qa/COA_WP07.pdf",
        uploadedBy: "wp07-master",
      },
    });
    await db.releaseDecision.create({
      data: {
        lotId: lot.id,
        decision: "PASS",
        reason: "WP-07 사전 승인",
        decidedBy: "wp07-master",
        decidedByName: "오혁진",
        reauthenticated: true,
        evidenceCount: 1,
        evidenceIdsJson: [ev.id],
      },
    });
    await db.releaseNotice.create({
      data: {
        noticeNo: "REL-20261220-WP07",
        noticeKind: "RELEASE",
        manufacturerCode: "DIA",
        lotCount: 1,
        lotIdsJson: [lot.id],
        snapshotRowsJson: [],
        fileName: "출하가능LOT목록_DIA_WP07.xlsx",
        fileSha256: "b".repeat(64),
        generatedBy: "wp07-master",
        generatedAt: new Date("2026-12-20T01:00:00.000Z"),
      },
    });
  }, 45000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.$disconnect();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
    await admin?.end();
  });

  it("[AC-01 · AC-08 · AC-12 · R-1 · AC-02 · AC-09 · R-4 · R-6] 출하 집계(재다운로드 불변·거래처코드 통합·반품미반영 안내) + 판매전표 대사(일치·초과차이·부분·미반영·금액불일치·ERP단독)", async () => {
    // Unauthenticated access blocked (401)
    expect((await summaryRoute.GET(new Request("http://localhost/api/m7/shipments/summary"))).status).toBe(401);
    expect((await salesReconRoute.GET(new Request("http://localhost/api/m7/sales-recon"))).status).toBe(401);

    // Upload 4 shipment lines:
    // Line 1: "(주)노블스" 100 EA -> will be MATCHED
    // Line 2: "노블스"    100 EA -> will be OVER_REFLECTED (ERP 120 EA -> +20 EA, AC-09)
    // Line 3: "㈜노블스"  100 EA -> will be AMOUNT_MISMATCH (ERP 100 EA, supply 99,999원 -> 1원 차이, R-6)
    // Line 4: "노블스"    100 EA -> will be UNREFLECTED (ERP 0 EA)
    const shipFile = await makeXlsxFile(
      "출하보고",
      [
        ["출하일", "거래처", "주문번호", "품목코드", "품목명", "수량", "LOT", "비고"],
        ["2026-12-21", "(주)노블스", "PO-WP07-1", "MKRIA00601A0", "INCLEAR VA 6P", 100, "LOT-WP07-1", "1번"],
        ["2026-12-21", "노블스", "PO-WP07-2", "MKRIA00601A0", "INCLEAR VA 6P", 100, "LOT-WP07-1", "2번"],
        ["2026-12-21", "㈜노블스", "PO-WP07-3", "MKRIA00601A0", "INCLEAR VA 6P", 100, "LOT-WP07-1", "3번"],
        ["2026-12-21", "노블스", "PO-WP07-4", "MKRIA00601A0", "INCLEAR VA 6P", 100, "LOT-WP07-1", "4번"],
      ],
      "wp07_shipments.xlsx"
    );
    const fd = new FormData();
    fd.append("file", shipFile);
    fd.append("manufacturerCode", "DIA");
    const upRes = await shipmentsRoute.POST(
      authed("http://localhost/api/m7/shipments", { method: "POST", body: fd })
    );
    expect(upRes.status).toBe(201);
    const { batch } = await upRes.json();

    // AC-01: Download ECOUNT sales Excel 3 times -> shipped qty MUST stay 400 EA (never 1,200!)
    let traceKeys: string[] = [];
    for (let k = 0; k < 3; k++) {
      const expRes = await shipmentsExportRoute.POST(
        authed(`http://localhost/api/m7/shipments/${batch.id}/export`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: batch.id }) }
      );
      expect(expRes.status).toBe(200);
      if (k === 0) {
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(
          Buffer.from(await expRes.arrayBuffer()) as unknown as Parameters<typeof wb.xlsx.load>[0]
        );
        const ws = wb.worksheets[0];
        traceKeys = [2, 3, 4, 5].map(
          (r) => parseEcountTraceKey(String(ws.getRow(r).getCell(23).value ?? ""))!.raw
        );
      }
    }
    expect(traceKeys.length).toBe(4);

    // Check summary: AC-01 (400 EA), AC-12 (1 merged customer for 4248801732), AC-08 (returnsExcludedNote)
    const sumRes = await summaryRoute.GET(
      authed("http://localhost/api/m7/shipments/summary")
    );
    expect(sumRes.status).toBe(200);
    const sumJson = await sumRes.json();
    expect(sumJson.totalShippedQty).toBe(400);
    expect(sumJson.byCustomer.length).toBe(1);
    expect(sumJson.byCustomer[0].customerCode).toBe("4248801732");
    expect(sumJson.byCustomer[0].totalShippedQty).toBe(400);
    expect(sumJson.byLot.length).toBe(1);
    expect(sumJson.byLot[0].totalShippedQty).toBe(400);
    expect(sumJson.byLot[0].returnsExcludedNote).toBe(RETURNS_EXCLUDED_NOTE);

    // Build ECOUNT 판매현황 Excel with:
    // - Line 1 (traceKeys[0]): 100 EA, supply 100,000, vat 10,000, total 110,000 -> MATCHED
    // - Line 2 (traceKeys[1]): 120 EA, supply 120,000, vat 12,000, total 132,000 -> OVER_REFLECTED (+20 EA, AC-09)
    // - Line 3 (traceKeys[2]): 100 EA, supply 99,999, vat 10,000, total 109,999 -> AMOUNT_MISMATCH (-1원, R-6)
    // - Line 4 (traceKeys[3]): omitted -> UNREFLECTED
    // - Extra ERP row: unmatched -> ERP_ONLY
    const erpFile = await makeXlsxFile(
      "판매현황",
      [
        ["일자", "전표번호", "거래처코드", "거래처명", "품목코드", "수량", "단가", "공급가액", "부가세", "금액합계", "UDI코드", "비고"],
        ["2026-12-21", "SL-001", "4248801732", "㈜노블스", "MKRIA00601A0", 100, 1000, 100000, 10000, 110000, "LOT-WP07-1", traceKeys[0]],
        ["2026-12-21", "SL-002", "4248801732", "노블스", "MKRIA00601A0", 120, 1000, 120000, 12000, 132000, "LOT-WP07-1", traceKeys[1]],
        ["2026-12-21", "SL-003", "4248801732", "㈜노블스", "MKRIA00601A0", 100, 1000, 99999, 10000, 109999, "LOT-WP07-1", traceKeys[2]],
        ["2026-12-21", "SL-999", "9999999999", "미등록고객", "MKRIA00601A0", 50, 1000, 50000, 5000, 55000, "LOT-UNKNOWN", "수기전표"],
      ],
      "ecount_sales_report.xlsx"
    );

    const rFd = new FormData();
    rFd.append("file", erpFile);
    const reconRes = await salesReconRoute.POST(
      authed("http://localhost/api/m7/sales-recon", { method: "POST", body: rFd })
    );
    expect(reconRes.status).toBe(201);
    const reconJson = await reconRes.json();
    expect(reconJson.duplicate).toBe(false);
    expect(reconJson.batch.matchedCount).toBe(1);
    expect(reconJson.batch.overReflectedCount).toBe(1);
    expect(reconJson.batch.amountMismatchCount).toBe(1);
    expect(reconJson.batch.unreflectedCount).toBe(1);
    expect(reconJson.batch.erpOnlyCount).toBe(1);

    const overLine = reconJson.batch.lines.find(
      (l: { status: string }) => l.status === "OVER_REFLECTED"
    );
    expect(overLine.qtyDiff).toBe(20);

    const amtLine = reconJson.batch.lines.find(
      (l: { status: string }) => l.status === "AMOUNT_MISMATCH"
    );
    expect(amtLine.amountDiff).toBe(-1);

    // Same file re-upload -> duplicate: true, 0 new batches
    const rFd2 = new FormData();
    rFd2.append("file", erpFile);
    const reconDup = await salesReconRoute.POST(
      authed("http://localhost/api/m7/sales-recon", { method: "POST", body: rFd2 })
    );
    expect(reconDup.status).toBe(200);
    expect((await reconDup.json()).duplicate).toBe(true);

    // Exact LOT filter test: A-1 must NOT include A-10!
    const lotA1 = await db.lot.create({
      data: { manufacturerCode: "DIA", itemCode: "MKRIA00601A0", rawLotNo: "A-1", normalizedLotNo: "A-1", createdBy: "wp07-master" },
    });
    const lotA10 = await db.lot.create({
      data: { manufacturerCode: "DIA", itemCode: "MKRIA00601A0", rawLotNo: "A-10", normalizedLotNo: "A-10", createdBy: "wp07-master" },
    });
    const extraBatch = await db.shipmentReportBatch.create({
      data: {
        fileName: "lot_exact.xlsx",
        fileSha256: "e".repeat(64),
        manufacturerCode: "DIA",
        uploadedBy: "wp07-master",
        lines: {
          create: [
            {
              lineNo: 1,
              sourceKey: "exact-a1",
              shipDate: new Date("2026-12-21T00:00:00.000Z"),
              customerCode: "4248801732",
              customerName: "㈜노블스",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "10",
              lotNo: "A-1",
              lotId: lotA1.id,
              warehouseCode: "W-DIA",
            },
            {
              lineNo: 2,
              sourceKey: "exact-a10",
              shipDate: new Date("2026-12-21T00:00:00.000Z"),
              customerCode: "4248801732",
              customerName: "㈜노블스",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "99",
              lotNo: "A-10",
              lotId: lotA10.id,
              warehouseCode: "W-DIA",
            },
          ],
        },
      },
    });
    expect(extraBatch.id).toBeTruthy();

    const exactRes = await summaryRoute.GET(
      authed("http://localhost/api/m7/shipments/summary?lotNo=A-1")
    );
    expect(exactRes.status).toBe(200);
    const exactJson = await exactRes.json();
    expect(exactJson.totalShippedQty).toBe(10);
    expect(exactJson.byLot.length).toBe(1);
    expect(exactJson.byLot[0].lotNo).toBe("A-1");
  });
});
