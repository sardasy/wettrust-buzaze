import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createM7SessionToken,
  M7_SESSION_COOKIE,
} from "@/lib/m7-session";
import { parseEcountTraceKey } from "@/modules/m7/release/rules";

const baseUrl = process.env.M7_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const schema = `wp08a_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

async function makeXlsxFile(sheetName: string, rows: unknown[][], fileName: string) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  for (const r of rows) ws.addRow(r);
  const buf = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
  return new File([buf], fileName, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

describe.skipIf(!baseUrl)("WP-08A 시장출하 판정과 LOT 추적 PostgreSQL 통합 테스트 (AC-01~AC-12)", () => {
  let db: PrismaClient;
  let admin: pg.Client;
  let lotsRoute: typeof import("@/app/api/m7/lots/route");
  let evidenceRoute: typeof import("@/app/api/m7/lots/[id]/evidence/route");
  let decisionsRoute: typeof import("@/app/api/m7/lots/[id]/decisions/route");
  let traceRoute: typeof import("@/app/api/m7/lots/[id]/trace/route");
  let gapsRoute: typeof import("@/app/api/m7/lots/[id]/gaps/route");
  let noticesRoute: typeof import("@/app/api/m7/release-notices/route");
  let incidentsRoute: typeof import("@/app/api/m7/unreleased-incidents/route");
  let resolveRoute: typeof import("@/app/api/m7/unreleased-incidents/[id]/resolve/route");
  let shipmentsRoute: typeof import("@/app/api/m7/shipments/route");
  let shipmentsExportRoute: typeof import("@/app/api/m7/shipments/[id]/export/route");
  let shipmentsSplitRoute: typeof import("@/app/api/m7/shipments/[id]/split/route");
  let qualityRoute: typeof import("@/app/api/m7/quality-records/route");

  const MASTER_PASS = "wp08a-secret-pass";

  const authed = (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set(
      "cookie",
      `${M7_SESSION_COOKIE}=${createM7SessionToken("qa-master", "MASTER")}`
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
    vi.stubEnv("M7_USERS", `qa-master:${MASTER_PASS}:MASTER`);

    const prismaMod = await import("@/lib/prisma");
    db = prismaMod.prisma;

    [
      lotsRoute,
      evidenceRoute,
      decisionsRoute,
      traceRoute,
      gapsRoute,
      noticesRoute,
      incidentsRoute,
      resolveRoute,
      shipmentsRoute,
      shipmentsExportRoute,
      shipmentsSplitRoute,
      qualityRoute,
    ] = await Promise.all([
      import("@/app/api/m7/lots/route"),
      import("@/app/api/m7/lots/[id]/evidence/route"),
      import("@/app/api/m7/lots/[id]/decisions/route"),
      import("@/app/api/m7/lots/[id]/trace/route"),
      import("@/app/api/m7/lots/[id]/gaps/route"),
      import("@/app/api/m7/release-notices/route"),
      import("@/app/api/m7/unreleased-incidents/route"),
      import("@/app/api/m7/unreleased-incidents/[id]/resolve/route"),
      import("@/app/api/m7/shipments/route"),
      import("@/app/api/m7/shipments/[id]/export/route"),
      import("@/app/api/m7/shipments/[id]/split/route"),
      import("@/app/api/m7/quality-records/route"),
    ]);

    await db.manufacturer.createMany({
      data: [
        { code: "DIA", name: "다이아", kind: "CONTRACT", ecountWarehouseCode: "W-DIA", active: true },
        { code: "NEWNNEW", name: "뉴앤뉴", kind: "CONTRACT", ecountWarehouseCode: "W-NN", active: true },
      ],
    });

    await db.item.createMany({
      data: [
        {
          ecountCode: "MKRIA00601A0",
          ecountItemCode: "MKRIA00601A0",
          name: "INCLEAR VA 6P",
          spec: "6PCS",
          category: "FINISHED",
          stockUnit: "EA",
          defaultUnitPrice: "1000",
        },
        {
          ecountCode: "MKRIA01201A0",
          ecountItemCode: "MKRIA01201A0",
          name: "INCLEAR VA 12P",
          spec: "12PCS",
          category: "FINISHED",
          stockUnit: "EA",
          defaultUnitPrice: "2000",
        },
      ],
    });

    await db.vendor.create({
      data: {
        name: "㈜노블스",
        businessRegNo: "424-88-01732",
        businessRegNoDigits: "4248801732",
        ecountVendorCode: "4248801732",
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

  async function createLotWithEvidenceAndDecision(params: {
    lotNo: string;
    itemCode?: string;
    completedQty?: number;
    decision?: "PASS" | "HOLD" | "FAIL";
    withEvidence?: boolean;
  }) {
    const lotRes = await lotsRoute.POST(
      authed("http://localhost/api/m7/lots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          manufacturerCode: "DIA",
          itemCode: params.itemCode ?? "MKRIA00601A0",
          lotNo: params.lotNo,
          completedQty: params.completedQty ?? 5760,
        }),
      })
    );
    expect(lotRes.status).toBe(201);
    const { lot } = await lotRes.json();

    if (params.withEvidence !== false) {
      const evRes = await evidenceRoute.POST(
        authed(`http://localhost/api/m7/lots/${lot.id}/evidence`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fileName: `COA_${params.lotNo}.pdf`,
            contentText: `COA-DATA-${params.lotNo}`,
            evidenceType: "COA",
          }),
        }),
        { params: Promise.resolve({ id: lot.id }) }
      );
      expect(evRes.status).toBe(201);
    }

    let decisionRecord = null;
    if (params.decision) {
      const decRes = await decisionsRoute.POST(
        authed(`http://localhost/api/m7/lots/${lot.id}/decisions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision: params.decision,
            decidedByName: "오혁진",
            reason: `테스트 판정 ${params.decision}`,
            password: MASTER_PASS,
          }),
        }),
        { params: Promise.resolve({ id: lot.id }) }
      );
      expect(decRes.status).toBe(201);
      decisionRecord = (await decRes.json()).decision;
    }

    return { lot, decision: decisionRecord };
  }

  it("[AC-09 · M-1 · 재인증] 증빙 없는 PASS 거부(400), 비밀번호 미입력 거부(401), 증빙 첨부 후 PASS 성공", async () => {
    const { lot } = await createLotWithEvidenceAndDecision({
      lotNo: "LOT-AC09-NOEV",
      withEvidence: false,
    });

    // Wrong/missing password -> 401 REAUTH_REQUIRED
    const badAuth = await decisionsRoute.POST(
      authed(`http://localhost/api/m7/lots/${lot.id}/decisions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "PASS",
          decidedByName: "오혁진",
          reason: "비밀번호 누락",
          password: "wrong-password",
        }),
      }),
      { params: Promise.resolve({ id: lot.id }) }
    );
    expect(badAuth.status).toBe(401);
    expect((await badAuth.json()).code).toBe("REAUTH_REQUIRED");

    // No evidence -> 400 EVIDENCE_REQUIRED
    const noEv = await decisionsRoute.POST(
      authed(`http://localhost/api/m7/lots/${lot.id}/decisions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "PASS",
          decidedByName: "오혁진",
          reason: "증빙 없음",
          password: MASTER_PASS,
        }),
      }),
      { params: Promise.resolve({ id: lot.id }) }
    );
    expect(noEv.status).toBe(400);
    expect((await noEv.json()).code).toBe("EVIDENCE_REQUIRED");

    // Upload COA evidence -> server computes SHA-256 -> PASS succeeds
    const evRes = await evidenceRoute.POST(
      authed(`http://localhost/api/m7/lots/${lot.id}/evidence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: "COA_AC09.pdf",
          contentText: "COA-BINARY-AC09",
          evidenceType: "COA",
        }),
      }),
      { params: Promise.resolve({ id: lot.id }) }
    );
    expect(evRes.status).toBe(201);
    const evJson = await evRes.json();
    expect(evJson.evidence.fileSha256).toMatch(/^[a-f0-9]{64}$/);

    const ok = await decisionsRoute.POST(
      authed(`http://localhost/api/m7/lots/${lot.id}/decisions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "PASS",
          decidedByName: "오혁진",
          reason: "COA 확인 완료",
          password: MASTER_PASS,
        }),
      }),
      { params: Promise.resolve({ id: lot.id }) }
    );
    expect(ok.status).toBe(201);
  });

  it("[AC-10 · M-2] ReleaseDecision SQL UPDATE/DELETE는 DB 트리거가 직접 거부한다", async () => {
    const { decision } = await createLotWithEvidenceAndDecision({
      lotNo: "LOT-AC10-IMMUT",
      decision: "PASS",
    });

    await expect(
      admin.query(`UPDATE "${schema}"."ReleaseDecision" SET decision = 'HOLD' WHERE id = $1`, [
        decision.id,
      ])
    ).rejects.toThrow(/append-only/i);

    await expect(
      admin.query(`DELETE FROM "${schema}"."ReleaseDecision" WHERE id = $1`, [decision.id])
    ).rejects.toThrow(/append-only/i);

    // M-2: PATCH /api/m7/quality-records removed
    expect("PATCH" in qualityRoute).toBe(false);
  });

  it("[AC-03 · AC-06] 제조소 검사 PASS만으로는 시장출하 PASS로 자동 전환되지 않고 엑셀이 차단된다", async () => {
    const qaRes = await qualityRoute.POST(
      authed("http://localhost/api/m7/quality-records", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recordType: "INSPECTION_RESULT",
          manufacturerCode: "DIA",
          productionOrderNo: "PO-AC03",
          itemCode: "MKRIA00601A0",
          itemName: "INCLEAR VA 6P",
          lotNo: "LOT-QA-ONLY",
          qty: 1000,
          inspectedOn: "2026-12-20",
          result: "PASS",
        }),
      })
    );
    expect(qaRes.status).toBe(201);

    const file = await makeXlsxFile(
      "출하보고",
      [
        ["출하일", "거래처", "주문번호", "품목코드", "품목명", "수량", "LOT"],
        ["2026-12-21", "㈜노블스", "PO-AC03", "MKRIA00601A0", "INCLEAR VA 6P", 500, "LOT-QA-ONLY"],
      ],
      "ac03_qa_only.xlsx"
    );
    const fd = new FormData();
    fd.append("file", file);
    fd.append("manufacturerCode", "DIA");
    const upRes = await shipmentsRoute.POST(
      authed("http://localhost/api/m7/shipments", { method: "POST", body: fd })
    );
    expect(upRes.status).toBe(201);
    const { batch } = await upRes.json();

    const expGet = await shipmentsExportRoute.GET(
      authed(`http://localhost/api/m7/shipments/${batch.id}/export`),
      { params: Promise.resolve({ id: batch.id }) }
    );
    expect(expGet.status).toBe(400);
    expect((await expGet.json()).code).toBe("RELEASE_GATE_BLOCKED");

    const expPost = await shipmentsExportRoute.POST(
      authed(`http://localhost/api/m7/shipments/${batch.id}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: batch.id }) }
    );
    expect(expPost.status).toBe(400);
    expect((await expPost.json()).code).toBe("RELEASE_GATE_BLOCKED");
  });

  it("[AC-01 · AC-02 · AC-12 · G-1] LOT 3종(PASS·HOLD·FAIL)+미연결 5줄 → 전체 차단 3줄 반환 → 분리 시 PASS 2줄 생성 + 추적키 역조회", async () => {
    await createLotWithEvidenceAndDecision({ lotNo: "LOT-PASS-1", decision: "PASS" });
    await createLotWithEvidenceAndDecision({ lotNo: "LOT-HOLD-1", decision: "HOLD" });
    await createLotWithEvidenceAndDecision({ lotNo: "LOT-FAIL-1", decision: "FAIL" });

    // G-1: 출하 허가 LOT 목록 생성 — PASS LOT만 포함
    const noticeRes = await noticesRoute.POST(
      authed("http://localhost/api/m7/release-notices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manufacturerCode: "DIA", markSent: true }),
      })
    );
    expect(noticeRes.status).toBe(201);
    const noticeJson = await noticeRes.json();
    expect(noticeJson.notice.lotCount).toBeGreaterThanOrEqual(1);

    // 5 shipment rows: 2 PASS (LOT-PASS-1), 1 HOLD, 1 FAIL, 1 unlinked (no LOT)
    const file = await makeXlsxFile(
      "출하보고",
      [
        ["출하일", "거래처", "주문번호", "품목코드", "품목명", "수량", "LOT", "비고"],
        ["2026-12-21", "㈜노블스", "PO-MIX-01", "MKRIA00601A0", "INCLEAR VA 6P", 960, "LOT-PASS-1", "1차"],
        ["2026-12-21", "㈜노블스", "PO-MIX-01", "MKRIA00601A0", "INCLEAR VA 6P", 1920, "LOT-PASS-1", "2차"],
        ["2026-12-21", "㈜노블스", "PO-MIX-01", "MKRIA00601A0", "INCLEAR VA 6P", 480, "LOT-HOLD-1", "보류"],
        ["2026-12-21", "㈜노블스", "PO-MIX-01", "MKRIA00601A0", "INCLEAR VA 6P", 240, "LOT-FAIL-1", "불합격"],
        ["2026-12-21", "㈜노블스", "PO-MIX-01", "MKRIA00601A0", "INCLEAR VA 6P", 120, "", "미연결"],
      ],
      "ac01_mixed_5rows.xlsx"
    );
    const fd = new FormData();
    fd.append("file", file);
    fd.append("manufacturerCode", "DIA");
    const upRes = await shipmentsRoute.POST(
      authed("http://localhost/api/m7/shipments", { method: "POST", body: fd })
    );
    expect(upRes.status).toBe(201);
    const { batch } = await upRes.json();

    // Full block -> 0 files exported, 3 blocked rows returned
    const blockedRes = await shipmentsExportRoute.POST(
      authed(`http://localhost/api/m7/shipments/${batch.id}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: batch.id }) }
    );
    expect(blockedRes.status).toBe(400);
    const blockedJson = await blockedRes.json();
    expect(blockedJson.code).toBe("RELEASE_GATE_BLOCKED");
    expect(blockedJson.blockedCount).toBe(3);
    expect(blockedJson.passedCount).toBe(2);
    expect(blockedJson.canSplit).toBe(true);
    expect(await db.shipmentExportLog.count({ where: { batchId: batch.id } })).toBe(0);

    // Split blocked rows into HOLD_SPLIT batch -> remaining 2 PASS rows export cleanly!
    const splitRes = await shipmentsSplitRoute.POST(
      authed(`http://localhost/api/m7/shipments/${batch.id}/split`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "PASS 2건 우선 출고" }),
      }),
      { params: Promise.resolve({ id: batch.id }) }
    );
    expect(splitRes.status).toBe(201);
    const splitJson = await splitRes.json();
    expect(splitJson.movedLineCount).toBe(3);
    expect(splitJson.remainingPassCount).toBe(2);

    const expRes = await shipmentsExportRoute.POST(
      authed(`http://localhost/api/m7/shipments/${batch.id}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: batch.id }) }
    );
    expect(expRes.status).toBe(200);

    // AC-12: Check every row's 비고(23열) has SCM:{PO}:{LOT}:{lineKey} and reverse lookup works!
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      Buffer.from(await expRes.arrayBuffer()) as unknown as Parameters<typeof wb.xlsx.load>[0]
    );
    const ws = wb.worksheets[0];
    expect(ws.rowCount).toBe(3); // 1 header + 2 PASS rows
    for (let r = 2; r <= 3; r++) {
      const remark = String(ws.getRow(r).getCell(23).value ?? "");
      const parsed = parseEcountTraceKey(remark);
      expect(parsed).not.toBeNull();
      expect(parsed!.productionOrderNo).toBe("PO-MIX-01");
      expect(parsed!.lotNo).toBe("LOT-PASS-1");

      const revRes = await lotsRoute.GET(
        authed(`http://localhost/api/m7/lots?traceKey=${encodeURIComponent(parsed!.raw)}`)
      );
      expect(revRes.status).toBe(200);
      const revJson = await revRes.json();
      expect(revJson.matches.length).toBe(1);
      expect(revJson.matches[0].lotNo).toBe("LOT-PASS-1");
      expect(revJson.matches[0].productionOrderNo).toBe("PO-MIX-01");
    }
  });

  it("[AC-11 · G-2 · G-3 · M-6] 허가 전 LOT 출하보고 → 사건 1건 생성 → 사후 PASS+사유 해소 후 엑셀 생성 + trace/gaps 구분", async () => {
    const file = await makeXlsxFile(
      "출하보고",
      [
        ["출하일", "거래처", "주문번호", "품목코드", "품목명", "수량", "LOT"],
        ["2026-12-21", "㈜노블스", "PO-AC11", "MKRIA00601A0", "INCLEAR VA 6P", 960, "LOT-AC11-EARLY"],
      ],
      "ac11_early_ship.xlsx"
    );
    const fd = new FormData();
    fd.append("file", file);
    fd.append("manufacturerCode", "DIA");
    const upRes = await shipmentsRoute.POST(
      authed("http://localhost/api/m7/shipments", { method: "POST", body: fd })
    );
    expect(upRes.status).toBe(201);
    const upJson = await upRes.json();
    expect(upJson.incidentsCreated.length).toBe(1);
    const incidentId = upJson.incidentsCreated[0].id;
    const batchId = upJson.batch.id;

    // Incident exists as OPEN
    const incListRes = await incidentsRoute.GET(
      authed("http://localhost/api/m7/unreleased-incidents?status=OPEN")
    );
    const incList = (await incListRes.json()).incidents as Array<{ id: string; lotId: string }>;
    const inc = incList.find((x) => x.id === incidentId)!;
    expect(inc).toBeDefined();

    // Post-hoc evidence + PASS decision
    await evidenceRoute.POST(
      authed(`http://localhost/api/m7/lots/${inc.lotId}/evidence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: "COA_AC11.pdf", contentText: "AC11", evidenceType: "COA" }),
      }),
      { params: Promise.resolve({ id: inc.lotId }) }
    );
    await decisionsRoute.POST(
      authed(`http://localhost/api/m7/lots/${inc.lotId}/decisions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "PASS",
          decidedByName: "오혁진",
          reason: "사후 성적서 적합 확인",
          password: MASTER_PASS,
        }),
      }),
      { params: Promise.resolve({ id: inc.lotId }) }
    );

    // Still blocked until OPEN incident is resolved with a reason!
    const stillBlocked = await shipmentsExportRoute.POST(
      authed(`http://localhost/api/m7/shipments/${batchId}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: batchId }) }
    );
    expect(stillBlocked.status).toBe(400);
    expect((await stillBlocked.json()).blockedLines[0].reasonCode).toBe("UNRESOLVED_INCIDENT");

    // Resolve incident -> now export succeeds!
    const resInc = await resolveRoute.POST(
      authed(`http://localhost/api/m7/unreleased-incidents/${incidentId}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "RESOLVED_PASS",
          resolutionNote: "긴급 직출하 후 성적서 검증 완료",
        }),
      }),
      { params: Promise.resolve({ id: incidentId }) }
    );
    expect(resInc.status).toBe(200);

    const expOk = await shipmentsExportRoute.POST(
      authed(`http://localhost/api/m7/shipments/${batchId}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: batchId }) }
    );
    expect(expOk.status).toBe(200);

    // M-6: trace returns unimplemented stages as implemented: false; gaps returns 0 real gaps
    const traceRes = await traceRoute.GET(
      authed(`http://localhost/api/m7/lots/${inc.lotId}/trace`),
      { params: Promise.resolve({ id: inc.lotId }) }
    );
    const traceJson = await traceRes.json();
    expect(traceJson.stages.some((s: { implemented: boolean }) => s.implemented === false)).toBe(true);

    const gapsRes = await gapsRoute.GET(
      authed(`http://localhost/api/m7/lots/${inc.lotId}/gaps`),
      { params: Promise.resolve({ id: inc.lotId }) }
    );
    const gapsJson = await gapsRes.json();
    expect(gapsJson.gapCount).toBe(0);
  });

  it("[AC-05] HOLD 등록과 엑셀 생성 동시 20회 반복 — 직렬화 불일치 0건", async () => {
    for (let i = 1; i <= 20; i++) {
      const lotNo = `LOT-RACE-${String(i).padStart(2, "0")}`;
      const { lot, decision: passDecision } = await createLotWithEvidenceAndDecision({
        lotNo,
        decision: "PASS",
      });

      const file = await makeXlsxFile(
        "출하보고",
        [
          ["출하일", "거래처", "주문번호", "품목코드", "품목명", "수량", "LOT"],
          ["2026-12-21", "㈜노블스", `PO-RACE-${i}`, "MKRIA00601A0", "INCLEAR VA 6P", 96, lotNo],
        ],
        `race_${i}.xlsx`
      );
      const fd = new FormData();
      fd.append("file", file);
      fd.append("manufacturerCode", "DIA");
      const upRes = await shipmentsRoute.POST(
        authed("http://localhost/api/m7/shipments", { method: "POST", body: fd })
      );
      const { batch } = await upRes.json();

      // Race HOLD vs Export concurrently!
      const [holdRes, expRes] = await Promise.all([
        decisionsRoute.POST(
          authed(`http://localhost/api/m7/lots/${lot.id}/decisions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              decision: "HOLD",
              decidedByName: "오혁진",
              reason: `동시성 보류 ${i}`,
              password: MASTER_PASS,
            }),
          }),
          { params: Promise.resolve({ id: lot.id }) }
        ),
        shipmentsExportRoute.POST(
          authed(`http://localhost/api/m7/shipments/${batch.id}/export`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          }),
          { params: Promise.resolve({ id: batch.id }) }
        ),
      ]);

      expect(holdRes.status).toBe(201);
      const holdJson = await holdRes.json();

      if (expRes.status === 400) {
        // HOLD won -> 0 export logs for this batch
        expect(await db.shipmentExportLog.count({ where: { batchId: batch.id } })).toBe(0);
      } else {
        // Export won -> recorded releaseDecisionId MUST be passDecision.id AND HOLD sees it in affectedExports!
        expect(expRes.status).toBe(200);
        const expLines = await db.shipmentExportLine.findMany({ where: { lotId: lot.id } });
        expect(expLines.length).toBe(1);
        expect(expLines[0].releaseDecisionId).toBe(passDecision.id);
        expect(
          holdJson.affectedExports.some((a: { batchId: string }) => a.batchId === batch.id)
        ).toBe(true);
      }
    }
  }, 60000);

  it("[M-3 · M-4] 앞자리 0 LOT는 합치지 않고 경고, 분할 완료 수량 누적, 출하 수량 초과 경고", async () => {
    const r1 = await lotsRoute.POST(
      authed("http://localhost/api/m7/lots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          manufacturerCode: "DIA",
          itemCode: "MKRIA01201A0",
          lotNo: "00123",
          completedQty: 100,
        }),
      })
    );
    expect(r1.status).toBe(201);

    // Split completion on same LOT (with spaces) accumulates totalCompletedQty -> 250
    const r1b = await lotsRoute.POST(
      authed("http://localhost/api/m7/lots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          manufacturerCode: "DIA",
          itemCode: "MKRIA01201A0",
          lotNo: " 00123 ",
          completedQty: 150,
        }),
      })
    );
    expect(r1b.status).toBe(201);
    expect((await r1b.json()).lot.totalCompletedQty).toBe(250);

    // Leading-zero variant "123" is NOT merged, emits warning!
    const r2 = await lotsRoute.POST(
      authed("http://localhost/api/m7/lots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          manufacturerCode: "DIA",
          itemCode: "MKRIA01201A0",
          lotNo: "123",
          completedQty: 50,
        }),
      })
    );
    expect(r2.status).toBe(201);
    const j2 = await r2.json();
    expect(j2.lot.normalizedLotNo).toBe("123");
    expect(j2.warnings.length).toBeGreaterThan(0);

    // M-4: Ship 300 > completed 250 on "00123" -> warning!
    const file = await makeXlsxFile(
      "출하보고",
      [
        ["출하일", "거래처", "주문번호", "품목코드", "품목명", "수량", "LOT"],
        ["2026-12-21", "㈜노블스", "PO-M4", "MKRIA01201A0", "INCLEAR VA 12P", 300, "00123"],
      ],
      "m4_exceed.xlsx"
    );
    const fd = new FormData();
    fd.append("file", file);
    fd.append("manufacturerCode", "DIA");
    const shipRes = await shipmentsRoute.POST(
      authed("http://localhost/api/m7/shipments", { method: "POST", body: fd })
    );
    expect(shipRes.status).toBe(201);
    const shipJson = await shipRes.json();
    expect(shipJson.warnings.some((w: string) => w.includes("초과"))).toBe(true);
  });
});
