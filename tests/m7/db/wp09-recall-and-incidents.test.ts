import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";

const baseUrl = process.env.M7_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const schema = `wp09_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

describe.skipIf(!baseUrl)("WP-09 모의회수 · 실제회수 · 통합 품질사건 PostgreSQL 통합 테스트", () => {
  let db: PrismaClient;
  let admin: pg.Client;
  let recallsRoute: typeof import("@/app/api/m7/recalls/route");
  let incidentsRoute: typeof import("@/app/api/m7/unreleased-incidents/route");
  let traceRoute: typeof import("@/app/api/m7/lots/[id]/trace/route");

  const authed = (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set(
      "cookie",
      `${M7_SESSION_COOKIE}=${createM7SessionToken("wp09-master", "MASTER")}`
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
    vi.stubEnv("M7_USERS", "wp09-master:secret:MASTER");

    const prismaMod = await import("@/lib/prisma");
    db = prismaMod.prisma;

    [recallsRoute, incidentsRoute, traceRoute] = await Promise.all([
      import("@/app/api/m7/recalls/route"),
      import("@/app/api/m7/unreleased-incidents/route"),
      import("@/app/api/m7/lots/[id]/trace/route"),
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
    await db.vendor.create({
      data: {
        name: "㈜노블스",
        businessRegNo: "424-88-01732",
        businessRegNoDigits: "4248801732",
        ecountVendorCode: "4248801732",
        contactPhone: "02-1234-5678",
        contactEmail: "qa@nobles.co.kr",
        taxType: "TAXABLE",
      },
    });
  }, 45000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.$disconnect();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
    await admin?.end();
  });

  it("모의회수 4요소(걸린시간·추적완료율·연락가능여부·범위한계), 기준시점 격리, DB 불변 트리거, 실제회수, 통합 품질사건을 검증한다", async () => {
    // Auth required
    expect((await recallsRoute.GET(new Request("http://localhost/api/m7/recalls"))).status).toBe(401);

    const lot = await db.lot.create({
      data: {
        manufacturerCode: "DIA",
        itemCode: "MKRIA00601A0",
        rawLotNo: "LOT-WP09-A",
        normalizedLotNo: "LOT-WP09-A",
        createdBy: "wp09-master",
      },
    });

    // Shipment batch uploaded BEFORE asOfAt:
    // - 100 EA confirmed (lotId + customerCode 4248801732)
    // - 50 EA unconfirmed (customerCode missing -> drops traceCompletenessPct below 100%)
    const t1 = new Date("2026-12-21T01:00:00.000Z");
    await db.shipmentReportBatch.create({
      data: {
        fileName: "before_asof.xlsx",
        fileSha256: "1".repeat(64),
        manufacturerCode: "DIA",
        uploadedBy: "wp09-master",
        uploadedAt: t1,
        lines: {
          create: [
            {
              lineNo: 1,
              sourceKey: "wp09-l1",
              shipDate: new Date("2026-12-21T00:00:00.000Z"),
              customerCode: "4248801732",
              customerName: "㈜노블스",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "100",
              lotNo: "LOT-WP09-A",
              lotId: lot.id,
              warehouseCode: "W-DIA",
            },
            {
              lineNo: 2,
              sourceKey: "wp09-l2",
              shipDate: new Date("2026-12-21T00:00:00.000Z"),
              customerCode: null,
              customerName: "미확정 도매처",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "50",
              lotNo: "LOT-WP09-A",
              lotId: lot.id,
              warehouseCode: "W-DIA",
            },
          ],
        },
      },
    });

    const asOf1 = "2026-12-21T02:00:00.000Z";
    const mockRes = await recallsRoute.POST(
      authed("http://localhost/api/m7/recalls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lotId: lot.id,
          recallType: "MOCK",
          reason: "반기 모의회수 훈련",
          asOfAt: asOf1,
          startedAt: new Date(Date.now() - 50).toISOString(),
        }),
      })
    );
    expect(mockRes.status).toBe(201);
    const { run: mockRun } = await mockRes.json();

    // 4 required indicators
    expect(mockRun.recallType).toBe("MOCK");
    expect(mockRun.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(mockRun.totalShippedQty).toBe(150);
    expect(mockRun.confirmedShippedQty).toBe(100);
    expect(mockRun.traceCompletenessPct).toBeCloseTo(66.67, 2);
    expect(mockRun.unconfirmedLineCount).toBe(1);
    expect(mockRun.totalCustomerCount).toBe(2);
    expect(mockRun.contactableCustomerCount).toBe(1);
    expect(mockRun.scopeLimitations).toEqual(
      expect.arrayContaining([
        expect.stringContaining("1차 거래처까지만"),
        expect.stringContaining("SCM 도입 이후"),
        expect.stringContaining("반품 미반영"),
      ])
    );

    const noblesTarget = mockRun.targets.find(
      (t: { customerCode: string | null }) => t.customerCode === "4248801732"
    );
    expect(noblesTarget.contactable).toBe(true);
    expect(noblesTarget.contactSummary).toContain("02-1234-5678");

    // DB immutability triggers block SQL UPDATE and DELETE on RecallRun & RecallTargetLine
    await expect(
      admin.query(`UPDATE "${schema}"."RecallRun" SET reason = 'tampered' WHERE id = $1`, [
        mockRun.id,
      ])
    ).rejects.toThrow(/append-only/i);
    await expect(
      admin.query(`DELETE FROM "${schema}"."RecallRun" WHERE id = $1`, [mockRun.id])
    ).rejects.toThrow(/append-only/i);
    await expect(
      admin.query(`DELETE FROM "${schema}"."RecallTargetLine" WHERE "recallRunId" = $1`, [
        mockRun.id,
      ])
    ).rejects.toThrow(/append-only/i);

    // Shipment uploaded AFTER asOf1 does NOT mix into mockRun; new ACTUAL run picks it up!
    await db.shipmentReportBatch.create({
      data: {
        fileName: "after_asof.xlsx",
        fileSha256: "2".repeat(64),
        manufacturerCode: "DIA",
        uploadedBy: "wp09-master",
        uploadedAt: new Date("2026-12-21T05:00:00.000Z"),
        lines: {
          create: [
            {
              lineNo: 1,
              sourceKey: "wp09-l3-after",
              shipDate: new Date("2026-12-21T00:00:00.000Z"),
              customerCode: "4248801732",
              customerName: "㈜노블스",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "200",
              lotNo: "LOT-WP09-A",
              lotId: lot.id,
              warehouseCode: "W-DIA",
            },
          ],
        },
      },
    });

    const actualRes = await recallsRoute.POST(
      authed("http://localhost/api/m7/recalls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lotId: lot.id,
          recallType: "ACTUAL",
          reason: "실제 회수 개시",
          asOfAt: "2026-12-21T06:00:00.000Z",
        }),
      })
    );
    expect(actualRes.status).toBe(201);
    const { run: actualRun } = await actualRes.json();
    expect(actualRun.recallType).toBe("ACTUAL");
    expect(actualRun.totalShippedQty).toBe(350); // 150 + 200

    // Saved mockRun remains unchanged at 150 EA
    const listRes = await recallsRoute.GET(
      authed(`http://localhost/api/m7/recalls?lotId=${lot.id}`)
    );
    const { runs } = await listRes.json();
    expect(runs.length).toBe(2);
    expect(runs.find((r: { id: string }) => r.id === mockRun.id).totalShippedQty).toBe(150);

    // Unified quality incident on same table as WP-08A UnreleasedShipmentIncident
    const incRes = await incidentsRoute.POST(
      authed("http://localhost/api/m7/unreleased-incidents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lotId: lot.id,
          incidentType: "QUALITY_DEFECT",
          description: "외관 불량 신고 접수",
        }),
      })
    );
    expect(incRes.status).toBe(201);

    // LOT trace includes unified incident AND implemented RECALL stage (2 runs)
    const traceRes = await traceRoute.GET(
      authed(`http://localhost/api/m7/lots/${lot.id}/trace`),
      { params: Promise.resolve({ id: lot.id }) }
    );
    const traceJson = await traceRes.json();
    const recallStage = traceJson.stages.find((s: { stage: string }) => s.stage === "RECALL");
    expect(recallStage.implemented).toBe(true);
    expect(recallStage.records.length).toBe(2);
    const incStage = traceJson.stages.find(
      (s: { stage: string }) => s.stage === "UNRELEASED_INCIDENT"
    );
    expect(incStage.records.some((r: { incidentType: string }) => r.incidentType === "QUALITY_DEFECT")).toBe(true);
  });
});
