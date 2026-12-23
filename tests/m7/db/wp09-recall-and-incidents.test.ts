import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";
import { computeRecallTargets } from "@/modules/m7/recall";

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
    await db.vendor.createMany({
      data: [
        {
          name: "㈜노블스",
          businessRegNo: "424-88-01732",
          businessRegNoDigits: "4248801732",
          ecountVendorCode: "4248801732",
          contactPhone: "02-1234-5678",
          contactEmail: "qa@nobles.co.kr",
          taxType: "TAXABLE",
        },
        {
          // P2-4: 거래처 마스터에 있으나 전화·이메일이 모두 없음 -> contactable: false
          name: "연락처없는도매",
          businessRegNo: "111-22-33333",
          businessRegNoDigits: "1112233333",
          ecountVendorCode: "1112233333",
          contactPhone: null,
          contactEmail: null,
          taxType: "TAXABLE",
        },
      ],
    });
  }, 45000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.$disconnect();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
    await admin?.end();
  });

  it("[P2-4 순수 경계] 출하 0건은 null, 100,000 중 1 미확정은 99.99% 상한(100% 반올림 금지), 연락처 없는 거래처는 contactable=false", () => {
    const empty = computeRecallTargets({
      lotId: "lot-empty",
      normalizedLotNo: "EMPTY",
      shipments: [],
      vendorsByEcountCode: new Map(),
    });
    expect(empty.traceCompletenessPct).toBeNull();

    const tinyUnconfirmed = computeRecallTargets({
      lotId: "lot-1",
      normalizedLotNo: "L1",
      shipments: [
        {
          shipmentLineId: "s1",
          batchId: "b1",
          shipDate: "2026-12-20",
          lotId: "lot-1",
          lotNo: "L1",
          customerCode: "1112233333",
          customerName: "연락처없는도매",
          shippedQty: 100_000,
          unit: "EA",
          releaseDecisionId: "dec-1",
          releaseDecisionStatus: "PASS",
          releaseDecisionSource: "EXPORT_AT_SHIPMENT",
          releaseDecisionDecidedAt: "2026-12-19T00:00:00.000Z",
          exportedAt: "2026-12-20T01:00:00.000Z",
        },
        {
          shipmentLineId: "s2",
          batchId: "b1",
          shipDate: "2026-12-20",
          lotId: "lot-1",
          lotNo: "L1",
          customerCode: null,
          customerName: "미확정",
          shippedQty: 1,
          unit: "EA",
          releaseDecisionId: null,
          releaseDecisionStatus: null,
          releaseDecisionSource: "NONE",
          releaseDecisionDecidedAt: null,
          exportedAt: null,
        },
      ],
      vendorsByEcountCode: new Map([
        [
          "1112233333",
          {
            ecountVendorCode: "1112233333",
            name: "연락처없는도매",
            contactPhone: null,
            contactEmail: null,
          },
        ],
      ]),
    });
    expect(tinyUnconfirmed.traceCompletenessPct).toBe(99.99);
    expect(tinyUnconfirmed.traceCompletenessPct).toBeLessThan(100);
    expect(tinyUnconfirmed.contactableCustomerCount).toBe(0);
  });

  it("[P1-1 · P1-2 · P1-3 · P2-4 · 불변 트리거] 기준일(shipDate) 미리보기→저장, 재시도 중복방지, 원출하 근거 보존, 단위별/미확정 개별 분리, DB 불변성 검증", async () => {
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
    const ev = await db.lotEvidence.create({
      data: {
        lotId: lot.id,
        evidenceType: "COA",
        fileName: "COA_WP09.pdf",
        fileSha256: "a".repeat(64),
        fileSize: 10,
        storagePath: "/nas/qa/COA_WP09.pdf",
        uploadedBy: "wp09-master",
      },
    });
    const passDec = await db.releaseDecision.create({
      data: {
        lotId: lot.id,
        decision: "PASS",
        reason: "적합",
        decidedBy: "wp09-master",
        decidedByName: "오혁진",
        reauthenticated: true,
        evidenceCount: 1,
        evidenceIdsJson: [ev.id],
      },
    });

    // Late-uploaded batch (uploadedAt 12-23) with actual shipDate 12-20 & 12-25:
    // - 100 EA confirmed (4248801732, shipDate 12-20)
    // - 2 CT confirmed (4248801732, shipDate 12-20 -> MUST NOT merge with EA!)
    // - 20 EA unconfirmed ("미확정 도매처", shipDate 12-20)
    // - 30 EA unconfirmed ("미확정 도매처", shipDate 12-20 -> MUST NOT merge by name!)
    // - 500 EA future shipDate (12-25 -> MUST be excluded when asOfDate = 2026-12-21!)
    const batch = await db.shipmentReportBatch.create({
      data: {
        fileName: "late_uploaded.xlsx",
        fileSha256: "1".repeat(64),
        manufacturerCode: "DIA",
        uploadedBy: "wp09-master",
        uploadedAt: new Date("2026-12-23T01:00:00.000Z"),
        lines: {
          create: [
            {
              lineNo: 1,
              sourceKey: "wp09-ea",
              shipDate: new Date("2026-12-20T00:00:00.000Z"),
              customerCode: "4248801732",
              customerName: "㈜노블스",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "100",
              unit: "EA",
              lotNo: "LOT-WP09-A",
              lotId: lot.id,
              warehouseCode: "W-DIA",
            },
            {
              lineNo: 2,
              sourceKey: "wp09-ct",
              shipDate: new Date("2026-12-20T00:00:00.000Z"),
              customerCode: "4248801732",
              customerName: "㈜노블스",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "2",
              unit: "CT",
              lotNo: "LOT-WP09-A",
              lotId: lot.id,
              warehouseCode: "W-DIA",
            },
            {
              lineNo: 3,
              sourceKey: "wp09-unc1",
              shipDate: new Date("2026-12-20T00:00:00.000Z"),
              customerCode: null,
              customerName: "미확정 도매처",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "20",
              unit: "EA",
              lotNo: "LOT-WP09-A",
              lotId: lot.id,
              warehouseCode: "W-DIA",
            },
            {
              lineNo: 4,
              sourceKey: "wp09-unc2",
              shipDate: new Date("2026-12-20T00:00:00.000Z"),
              customerCode: null,
              customerName: "미확정 도매처",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "30",
              unit: "EA",
              lotNo: "LOT-WP09-A",
              lotId: lot.id,
              warehouseCode: "W-DIA",
            },
            {
              lineNo: 5,
              sourceKey: "wp09-future",
              shipDate: new Date("2026-12-25T00:00:00.000Z"),
              customerCode: "4248801732",
              customerName: "㈜노블스",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "500",
              unit: "EA",
              lotNo: "LOT-WP09-A",
              lotId: lot.id,
              warehouseCode: "W-DIA",
            },
          ],
        },
      },
      include: { lines: true },
    });

    // Record an ECOUNT export for the 100 EA line ONLY so we verify EXPORT_AT_SHIPMENT vs CURRENT_LOT_DECISION
    const eaLine = batch.lines.find((l) => l.sourceKey === "wp09-ea")!;
    await db.shipmentExportLog.create({
      data: {
        batchId: batch.id,
        fileName: "sales_wp09.xlsx",
        fileSha256: "2".repeat(64),
        exportedBy: "wp09-master",
        exportedAt: new Date("2026-12-20T05:00:00.000Z"),
        lines: {
          create: [
            {
              shipmentLineId: eaLine.id,
              traceKey: "T-WP09-EA",
              lotId: lot.id,
              releaseDecisionId: passDec.id,
              qty: "100",
              unitPrice: 1000,
              supplyAmount: 100000,
              vatAmount: 10000,
              totalAmount: 110000,
            },
          ],
        },
      },
    });

    // Step 1 (P1-1): Preview does NOT write to DB
    const prevRes = await recallsRoute.POST(
      authed("http://localhost/api/m7/recalls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lotId: lot.id,
          recallType: "MOCK",
          asOfDate: "2026-12-21",
          reason: "반기 모의회수 훈련",
          preview: true,
        }),
      })
    );
    expect(prevRes.status).toBe(200);
    const prevJson = await prevRes.json();
    expect(prevJson.preview).toBe(true);
    expect(prevJson.idempotencyKey).toBeTruthy();
    expect(prevJson.previewHash).toBeTruthy();
    expect(await db.recallRun.count()).toBe(0);
    // 4 targets: 100 EA (4248801732), 2 CT (4248801732), 20 EA (unc1), 30 EA (unc2) — future 500 EA excluded!
    expect(prevJson.targets.length).toBe(4);
    // P2: unitSummaries separates EA & CT, and deduplicates customerCode 4248801732 to 1 company (NOT 2!)
    expect(prevJson.unitSummaries).toEqual([
      {
        unit: "CT",
        totalShippedQty: 2,
        confirmedShippedQty: 2,
        unconfirmedLineCount: 0,
        traceCompletenessPct: 100,
      },
      {
        unit: "EA",
        totalShippedQty: 150,
        confirmedShippedQty: 100,
        unconfirmedLineCount: 2,
        traceCompletenessPct: 66.66,
      },
    ]);
    // 1 deduplicated confirmed company (4248801732 across EA+CT) + 2 unconfirmed entries = 3 (NOT 4!)
    expect(prevJson.totalCustomerCount).toBe(3);
    expect(prevJson.contactableCustomerCount).toBe(1);

    // Re-review P1: Add a new shipment before asOfDate AFTER preview -> save with stale previewHash MUST return 409 PREVIEW_STALE!
    await db.shipmentLine.create({
      data: {
        batchId: batch.id,
        lineNo: 6,
        sourceKey: "wp09-ct-late",
        shipDate: new Date("2026-12-20T00:00:00.000Z"),
        customerCode: "4248801732",
        customerName: "㈜노블스",
        rawItemCode: "MKRIA00601A0",
        rawItemName: "INCLEAR VA 6P",
        ecountItemCode: "MKRIA00601A0",
        matched: true,
        qty: "1",
        unit: "CT",
        lotNo: "LOT-WP09-A",
        lotId: lot.id,
        warehouseCode: "W-DIA",
      },
    });

    const staleSaveRes = await recallsRoute.POST(
      authed("http://localhost/api/m7/recalls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lotId: lot.id,
          recallType: "MOCK",
          asOfDate: "2026-12-21",
          reason: "반기 모의회수 훈련",
          idempotencyKey: prevJson.idempotencyKey,
          previewHash: prevJson.previewHash,
          preview: false,
        }),
      })
    );
    expect(staleSaveRes.status).toBe(409);
    const staleJson = await staleSaveRes.json();
    expect(staleJson.code).toBe("PREVIEW_STALE");
    expect(staleJson.preview.previewHash).not.toBe(prevJson.previewHash);
    expect(await db.recallRun.count()).toBe(0);

    // Step 2 (P1-2): Confirm save with refreshed previewHash & idempotencyKey
    const savePayload = {
      lotId: lot.id,
      recallType: "MOCK",
      asOfDate: "2026-12-21",
      reason: "반기 모의회수 훈련",
      idempotencyKey: prevJson.idempotencyKey,
      previewHash: staleJson.preview.previewHash,
      preview: false,
    };
    const saveRes = await recallsRoute.POST(
      authed("http://localhost/api/m7/recalls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(savePayload),
      })
    );
    expect(saveRes.status).toBe(201);
    const { run: mockRun, duplicate: dup1 } = await saveRes.json();
    expect(dup1).toBe(false);
    expect(mockRun.asOfDate).toBe("2026-12-21");
    expect(mockRun.targets.length).toBe(4);
    expect(mockRun.totalCustomerCount).toBe(3);
    expect(mockRun.contactableCustomerCount).toBe(1);
    expect(mockRun.unitSummaries).toEqual([
      {
        unit: "CT",
        totalShippedQty: 3,
        confirmedShippedQty: 3,
        unconfirmedLineCount: 0,
        traceCompletenessPct: 100,
      },
      {
        unit: "EA",
        totalShippedQty: 150,
        confirmedShippedQty: 100,
        unconfirmedLineCount: 2,
        traceCompletenessPct: 66.66,
      },
    ]);

    // Verify P1-3 unit separation, P1-2 sourceLines provenance & decision source distinction
    const eaTarget = mockRun.targets.find(
      (t: { unit: string; confirmed: boolean }) => t.unit === "EA" && t.confirmed
    );
    expect(eaTarget.sourceLines[0]).toMatchObject({
      shipDate: "2026-12-20",
      qty: 100,
      unit: "EA",
      releaseDecisionId: passDec.id,
      releaseDecisionStatus: "PASS",
      releaseDecisionSource: "EXPORT_AT_SHIPMENT",
      exportedAt: "2026-12-20T05:00:00.000Z",
    });

    const ctTarget = mockRun.targets.find((t: { unit: string }) => t.unit === "CT");
    expect(ctTarget).toBeDefined();
    expect(ctTarget.shippedQty).toBe(3);
    expect(ctTarget.sourceLines.length).toBe(2);
    expect(ctTarget.sourceLines[0]).toMatchObject({
      shipDate: "2026-12-20",
      unit: "CT",
      releaseDecisionId: passDec.id,
      releaseDecisionStatus: "PASS",
      releaseDecisionSource: "CURRENT_LOT_DECISION",
      exportedAt: null,
    });

    // Verify P1-2 retry deduplication (same idempotencyKey -> 200 duplicate: true, 0 new rows)
    const retryRes = await recallsRoute.POST(
      authed("http://localhost/api/m7/recalls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(savePayload),
      })
    );
    expect(retryRes.status).toBe(200);
    const retryJson = await retryRes.json();
    expect(retryJson.duplicate).toBe(true);
    expect(retryJson.run.id).toBe(mockRun.id);
    expect(await db.recallRun.count()).toBe(1);

    // DB immutability triggers block SQL UPDATE/DELETE
    await expect(
      admin.query(`UPDATE "${schema}"."RecallRun" SET reason = 'tampered' WHERE id = $1`, [
        mockRun.id,
      ])
    ).rejects.toThrow(/append-only/i);
    await expect(
      admin.query(`DELETE FROM "${schema}"."RecallTargetLine" WHERE "recallRunId" = $1`, [
        mockRun.id,
      ])
    ).rejects.toThrow(/append-only/i);

    // Unified quality incident + LOT trace check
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

    const traceRes = await traceRoute.GET(
      authed(`http://localhost/api/m7/lots/${lot.id}/trace`),
      { params: Promise.resolve({ id: lot.id }) }
    );
    const traceJson = await traceRes.json();
    const recallStage = traceJson.stages.find((s: { stage: string }) => s.stage === "RECALL");
    expect(recallStage.implemented).toBe(true);
    expect(recallStage.records.length).toBe(1);
  });

  it("[재검토 P1] 공백이 다른 미연결 LOT 행('A  B' vs 'A B')도 정규화 후 확인 대상으로 누락 없이 포함된다", async () => {
    const spacedLot = await db.lot.create({
      data: {
        manufacturerCode: "DIA",
        itemCode: "MKRIA00601A0",
        rawLotNo: "A B",
        normalizedLotNo: "A B",
        createdBy: "wp09-master",
      },
    });
    await db.shipmentReportBatch.create({
      data: {
        fileName: "unlinked_double_space.xlsx",
        fileSha256: "3".repeat(64),
        manufacturerCode: "DIA",
        uploadedBy: "wp09-master",
        lines: {
          create: [
            {
              lineNo: 1,
              sourceKey: "wp09-double-space",
              shipDate: new Date("2026-12-20T00:00:00.000Z"),
              customerCode: "4248801732",
              customerName: "㈜노블스",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "40",
              unit: "EA",
              lotNo: "A  B", // double space!
              lotId: null, // unlinked!
              warehouseCode: "W-DIA",
            },
          ],
        },
      },
    });

    const prevRes = await recallsRoute.POST(
      authed("http://localhost/api/m7/recalls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lotId: spacedLot.id,
          recallType: "MOCK",
          asOfDate: "2026-12-21",
          reason: "공백 정규화 미연결 LOT 확인",
          preview: true,
        }),
      })
    );
    expect(prevRes.status).toBe(200);
    const prevJson = await prevRes.json();
    expect(prevJson.targets.length).toBe(1);
    expect(prevJson.targets[0].confirmed).toBe(false);
    expect(prevJson.targets[0].shippedQty).toBe(40);
    expect(prevJson.targets[0].sourceLines[0].lotNo).toBe("A  B");
    expect(prevJson.targets[0].sourceLines[0].releaseDecisionSource).toBe("NONE");
  });
});
