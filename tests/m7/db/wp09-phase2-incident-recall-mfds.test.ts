import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";

const baseUrl = process.env.M7_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const schema = `wp09p2_${randomUUID().replace(/-/g, "").slice(0, 10)}`;

describe.skipIf(!baseUrl)("WP-09 2차 — 품질사건 처리·실제 회수 추적·식약처 보고 근거 PostgreSQL 통합 테스트 (AC-01~AC-09)", () => {
  let db: PrismaClient;
  let admin: pg.Client;
  let incidentsRoute: typeof import("@/app/api/m7/unreleased-incidents/route");
  let incidentEventsRoute: typeof import("@/app/api/m7/unreleased-incidents/[id]/events/route");
  let mockRecallsRoute: typeof import("@/app/api/m7/recalls/route");
  let actualRecallsRoute: typeof import("@/app/api/m7/actual-recalls/route");
  let actualCustomerRoute: typeof import("@/app/api/m7/actual-recalls/[id]/customers/[customerId]/route");
  let actualReceiptsRoute: typeof import("@/app/api/m7/actual-recalls/[id]/receipts/route");
  let actualScopeRoute: typeof import("@/app/api/m7/actual-recalls/[id]/scope-changes/route");
  let actualCloseRoute: typeof import("@/app/api/m7/actual-recalls/[id]/close/route");
  let mfdsReportsRoute: typeof import("@/app/api/m7/mfds-reports/route");
  let mfdsReviewsRoute: typeof import("@/app/api/m7/mfds-reports/reviews/route");
  let mfdsSnapshotsRoute: typeof import("@/app/api/m7/mfds-reports/snapshots/route");
  let mfdsSubmissionsRoute: typeof import("@/app/api/m7/mfds-reports/snapshots/[id]/submissions/route");

  const authed = (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set(
      "cookie",
      `${M7_SESSION_COOKIE}=${createM7SessionToken("wp09p2-master", "MASTER")}`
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
    vi.stubEnv("M7_USERS", "wp09p2-master:secret:MASTER");

    const prismaMod = await import("@/lib/prisma");
    db = prismaMod.prisma;

    [
      incidentsRoute,
      incidentEventsRoute,
      mockRecallsRoute,
      actualRecallsRoute,
      actualCustomerRoute,
      actualReceiptsRoute,
      actualScopeRoute,
      actualCloseRoute,
      mfdsReportsRoute,
      mfdsReviewsRoute,
      mfdsSnapshotsRoute,
      mfdsSubmissionsRoute,
    ] = await Promise.all([
      import("@/app/api/m7/unreleased-incidents/route"),
      import("@/app/api/m7/unreleased-incidents/[id]/events/route"),
      import("@/app/api/m7/recalls/route"),
      import("@/app/api/m7/actual-recalls/route"),
      import("@/app/api/m7/actual-recalls/[id]/customers/[customerId]/route"),
      import("@/app/api/m7/actual-recalls/[id]/receipts/route"),
      import("@/app/api/m7/actual-recalls/[id]/scope-changes/route"),
      import("@/app/api/m7/actual-recalls/[id]/close/route"),
      import("@/app/api/m7/mfds-reports/route"),
      import("@/app/api/m7/mfds-reports/reviews/route"),
      import("@/app/api/m7/mfds-reports/snapshots/route"),
      import("@/app/api/m7/mfds-reports/snapshots/[id]/submissions/route"),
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
          name: "노블스",
          businessRegNo: "424-88-01732",
          businessRegNoDigits: "4248801732",
          ecountVendorCode: "4248801732",
          contactPhone: "02-1234-5678",
          contactEmail: "qa@nobles.co.kr",
          taxType: "TAXABLE",
        },
        {
          // 연락처 미등록 거래처 -> UNREGISTERED 검증
          name: "㈜마이픽셀아트",
          businessRegNo: "110-47-09981",
          businessRegNoDigits: "1104709981",
          ecountVendorCode: "1104709981",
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

  it("[AC-01 · AC-02 · AC-09] 무판정 출하 게이트 상태(RESOLVED_PASS) 보존 + 부적합 접수→제조소 회신→CAPA→종결→재개 감사 이력 & 불변 트리거", async () => {
    // AC-09: 미인증 401 차단
    expect((await actualRecallsRoute.GET(new Request("http://localhost/api/m7/actual-recalls"))).status).toBe(401);
    expect((await mfdsReportsRoute.GET(new Request("http://localhost/api/m7/mfds-reports"))).status).toBe(401);

    const lot = await db.lot.create({
      data: {
        manufacturerCode: "DIA",
        itemCode: "MKRIA00601A0",
        rawLotNo: "P2-LOT-001",
        normalizedLotNo: "P2-LOT-001",
        createdBy: "wp09p2-master",
      },
    });

    // AC-01: 기존 WP-08A 무판정 출하 사건(이미 RESOLVED_PASS)
    const gateInc = await db.unreleasedShipmentIncident.create({
      data: {
        incidentCode: "INC-GATE-001",
        incidentType: "UNRELEASED_SHIPMENT",
        lotId: lot.id,
        lotNoRaw: "P2-LOT-001",
        manufacturerCode: "DIA",
        itemCode: "MKRIA00601A0",
        status: "RESOLVED_PASS",
        resolutionNote: "당일 허가 확인 해소",
        resolvedBy: "wp09p2-master",
        resolvedAt: new Date(),
        investigationStatus: "RECEIVED",
      },
    });

    const invRes = await incidentEventsRoute.POST(
      authed(`http://localhost/api/m7/unreleased-incidents/${gateInc.id}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "INVESTIGATION_NOTE",
          nextStatus: "INVESTIGATING",
          title: "선출하 경위 조사 개시",
          content: "제조소 출하 담당자 확인 요청",
        }),
      }),
      { params: Promise.resolve({ id: gateInc.id }) }
    );
    expect(invRes.status).toBe(201);
    const invJson = await invRes.json();
    // WP-08A gate status MUST stay RESOLVED_PASS!
    expect(invJson.incident.status).toBe("RESOLVED_PASS");
    expect(invJson.incident.investigationStatus).toBe("INVESTIGATING");

    // AC-02: 부적합 접수 -> 제조소 회신 -> 시정조치 -> 종결(누락 차단) -> 종결 -> 재개
    const createRes = await incidentsRoute.POST(
      authed("http://localhost/api/m7/unreleased-incidents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lotId: lot.id,
          incidentType: "QUALITY_DEFECT",
          occurredOn: "2026-12-22",
          sourceDocRef: "/nas/qa/defect_001.pdf",
          description: "포장 봉합 불량 신고",
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const { incident: defect } = await createRes.json();
    expect(defect.events.length).toBe(1);
    expect(defect.events[0].eventType).toBe("RECEIVED");

    await incidentEventsRoute.POST(
      authed(`http://localhost/api/m7/unreleased-incidents/${defect.id}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "MANUFACTURER_REPLY",
          nextStatus: "INVESTIGATING",
          title: "다이아제약 1차 원인 회신",
          content: "실링 온도 편차 확인",
          evidenceRef: "/nas/qa/dia_reply_01.pdf",
        }),
      }),
      { params: Promise.resolve({ id: defect.id }) }
    );

    await incidentEventsRoute.POST(
      authed(`http://localhost/api/m7/unreleased-incidents/${defect.id}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "CAPA_RESULT",
          nextStatus: "ACTION_IN_PROGRESS",
          title: "시정·예방조치 완료",
          content: "히터 센서 교체 및 100% 재검사 완료",
          assignee: "다이아 QA",
          dueDate: "2026-12-25",
          evidenceRef: "/nas/qa/capa_01.pdf",
        }),
      }),
      { params: Promise.resolve({ id: defect.id }) }
    );

    // 종결 필수 근거 누락 시 400 차단
    const badClose = await incidentEventsRoute.POST(
      authed(`http://localhost/api/m7/unreleased-incidents/${defect.id}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "CLOSED",
          content: "종결 시도",
        }),
      }),
      { params: Promise.resolve({ id: defect.id }) }
    );
    expect(badClose.status).toBe(400);

    // 필수 근거 충족 종결
    const closeRes = await incidentEventsRoute.POST(
      authed(`http://localhost/api/m7/unreleased-incidents/${defect.id}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "CLOSED",
          title: "1차 종결",
          content: "원인 조치 및 영향 범위 확인 완료",
          impactScopeSummary: "LOT P2-LOT-001 1차 출하분 한정",
          investigationSummary: "실링 히터 온도 편차",
          actionSummary: "센서 교체 및 전수 재검사 완료",
          unresolvedDisposition: "미완료 항목 없음",
          closureReason: "CAPA 효과 확인 완료",
        }),
      }),
      { params: Promise.resolve({ id: defect.id }) }
    );
    expect(closeRes.status).toBe(201);
    const { event: closedEvent } = await closeRes.json();

    // 재개 시 기존 CLOSED 이벤트가 보존되고 새 REOPENED 이벤트 추가
    const reopenRes = await incidentEventsRoute.POST(
      authed(`http://localhost/api/m7/unreleased-incidents/${defect.id}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "REOPENED",
          title: "추가 불만 접수로 재개",
          content: "추가 거래처 클레임 사진 접수",
          evidenceRef: "/nas/qa/reopen_photo.jpg",
        }),
      }),
      { params: Promise.resolve({ id: defect.id }) }
    );
    expect(reopenRes.status).toBe(201);
    const reopenedJson = await reopenRes.json();
    expect(reopenedJson.incident.investigationStatus).toBe("REOPENED");
    expect(reopenedJson.incident.events.some((e: { id: string; eventType: string }) => e.id === closedEvent.id && e.eventType === "CLOSED")).toBe(true);
    expect(reopenedJson.incident.events.some((e: { eventType: string }) => e.eventType === "REOPENED")).toBe(true);

    // DB append-only trigger blocks UPDATE on QualityIncidentEvent
    await expect(
      admin.query(`UPDATE "${schema}"."QualityIncidentEvent" SET content = 'tampered' WHERE id = $1`, [
        closedEvent.id,
      ])
    ).rejects.toThrow(/append-only/i);
  });

  it("[AC-03 · AC-04 · AC-05 · AC-06 · AC-07 · AC-08] 170 EA 실제 회수 개시→분할입고/중복방지→연락실패/수기반품/단위혼재→출하추가/정정/미회수종결→식약처 v1/v2 버전·제출증빙", async () => {
    const lot = await db.lot.create({
      data: {
        manufacturerCode: "DIA",
        itemCode: "MKRIA00601A0",
        rawLotNo: "PILOT-170-LOT",
        normalizedLotNo: "PILOT-170-LOT",
        createdBy: "wp09p2-master",
      },
    });
    const batch = await db.shipmentReportBatch.create({
      data: {
        fileName: "pilot_170.xlsx",
        fileSha256: "9".repeat(64),
        manufacturerCode: "DIA",
        uploadedBy: "wp09p2-master",
        lines: {
          create: [
            {
              lineNo: 1,
              sourceKey: "p2-s1",
              shipDate: new Date("2026-12-20T00:00:00.000Z"),
              customerCode: "4248801732",
              customerName: "노블스",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "60",
              unit: "EA",
              lotNo: "PILOT-170-LOT",
              lotId: lot.id,
              warehouseCode: "W-DIA",
            },
            {
              lineNo: 2,
              sourceKey: "p2-s2",
              shipDate: new Date("2026-12-20T00:00:00.000Z"),
              customerCode: "4248801732",
              customerName: "노블스",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "40",
              unit: "EA",
              lotNo: "PILOT-170-LOT",
              lotId: lot.id,
              warehouseCode: "W-DIA",
            },
            {
              lineNo: 3,
              sourceKey: "p2-s3",
              shipDate: new Date("2026-12-20T00:00:00.000Z"),
              customerCode: "1104709981",
              customerName: "㈜마이픽셀아트",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "70",
              unit: "EA",
              lotNo: "PILOT-170-LOT",
              lotId: lot.id,
              warehouseCode: "W-DIA",
            },
          ],
        },
      },
    });

    // 1차 모의회수 실행 (AC-03: 모의회수와 실제회수 각각 조회 가능)
    const mockPrev = await (
      await mockRecallsRoute.POST(
        authed("http://localhost/api/m7/recalls", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lotId: lot.id,
            recallType: "MOCK",
            asOfDate: "2026-12-21",
            reason: "1차 모의회수 기준",
            preview: true,
          }),
        })
      )
    ).json();
    const mockSave = await (
      await mockRecallsRoute.POST(
        authed("http://localhost/api/m7/recalls", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lotId: lot.id,
            recallType: "MOCK",
            asOfDate: "2026-12-21",
            reason: "1차 모의회수 기준",
            idempotencyKey: mockPrev.idempotencyKey,
            previewHash: mockPrev.previewHash,
            preview: false,
          }),
        })
      )
    ).json();

    // 품질사건 등록 후 실제 회수 개시 (AC-03)
    const { incident } = await (
      await incidentsRoute.POST(
        authed("http://localhost/api/m7/unreleased-incidents", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lotId: lot.id,
            incidentType: "RECALL_TRIGGER",
            description: "실제 회수 개시 대상 사건",
          }),
        })
      )
    ).json();

    const actInitPayload = {
      incidentId: incident.id,
      lotId: lot.id,
      sourceMockRunId: mockSave.run.id,
      initiatedOn: "2026-12-23",
      scopeAsOfDate: "2026-12-21",
      initiationReason: "1차 모의회수 170 EA 기반 실제 회수 개시",
      idempotencyKey: "act-init-key-170",
    };
    const actRes = await actualRecallsRoute.POST(
      authed("http://localhost/api/m7/actual-recalls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(actInitPayload),
      })
    );
    expect(actRes.status).toBe(201);
    const { recallCase } = await actRes.json();
    expect(recallCase.summary.unitSummaries[0].totalShippedQty).toBe(170);
    expect(recallCase.customers.length).toBe(2);
    // 재시도 중복 방지 (AC-09)
    const actRetry = await actualRecallsRoute.POST(
      authed("http://localhost/api/m7/actual-recalls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(actInitPayload),
      })
    );
    expect(actRetry.status).toBe(200);
    expect((await actRetry.json()).duplicate).toBe(true);

    const nobles = recallCase.customers.find((c: { customerCode: string }) => c.customerCode === "4248801732");
    const pixel = recallCase.customers.find((c: { customerCode: string }) => c.customerCode === "1104709981");
    expect(nobles.shippedQty).toBe(100);
    expect(nobles.confirmedTargetQty).toBeNull(); // 확인 전 미확정
    expect(nobles.contactStatus).toBe("REGISTERED");
    expect(pixel.shippedQty).toBe(70);
    expect(pixel.contactStatus).toBe("UNREGISTERED"); // 연락처 미등록 (AC-05)

    // AC-04: 노블스 대상량 100 EA 확정 + 40 EA / 30 EA 분할 입고 + 중복 재전송 차단
    await actualCustomerRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${recallCase.id}/customers/${nobles.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "QTY_CONFIRMED",
          confirmedTargetQty: 100,
          note: "노블스 보유 수량 100 EA 확인",
        }),
      }),
      { params: Promise.resolve({ id: recallCase.id, customerId: nobles.id }) }
    );

    const r1Payload = {
      idempotencyKey: "rcpt-nobles-40",
      customerTargetId: nobles.id,
      receivedOn: "2026-12-23",
      qty: 40,
      unit: "EA",
      warehouseName: "세종 창고 (W-SJ)",
      evidenceRef: "/nas/recall/rcpt_40.pdf",
    };
    const r1Res = await actualReceiptsRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${recallCase.id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(r1Payload),
      }),
      { params: Promise.resolve({ id: recallCase.id }) }
    );
    expect(r1Res.status).toBe(201);
    const r1Json = await r1Res.json();

    // 동일 입고 재전송 -> 200 duplicate, 누계 불변 (AC-04)
    const r1Dup = await actualReceiptsRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${recallCase.id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(r1Payload),
      }),
      { params: Promise.resolve({ id: recallCase.id }) }
    );
    expect(r1Dup.status).toBe(200);
    expect((await r1Dup.json()).duplicate).toBe(true);

    const r2Res = await actualReceiptsRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${recallCase.id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: "rcpt-nobles-30",
          customerTargetId: nobles.id,
          receivedOn: "2026-12-24",
          qty: 30,
          unit: "EA",
          warehouseName: "세종 창고 (W-SJ)",
          evidenceRef: "/nas/recall/rcpt_30.pdf",
        }),
      }),
      { params: Promise.resolve({ id: recallCase.id }) }
    );
    const r2Json = await r2Res.json();
    const noblesAfterSplit = r2Json.recallCase.customers.find((c: { id: string }) => c.id === nobles.id);
    expect(noblesAfterSplit.effectiveRecoveredQty).toBe(70);
    expect(noblesAfterSplit.unrecoveredQty).toBe(30);

    // AC-05: 마이픽셀아트 연락 실패 + 수기 반품 참조 기록 (자동 차감 금지!)
    const failRes = await actualCustomerRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${recallCase.id}/customers/${pixel.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "CONTACT_FAILED",
          contactChannel: "전화",
          contactResult: "부재중",
          manualReturnRef: "수기반품대장-2026-12-05",
          manualReturnQtyNote: "수기 반품 10 EA 추정(미확인)",
          note: "1차 유선 연락 실패, 수기 반품대장 참조만 기록",
        }),
      }),
      { params: Promise.resolve({ id: recallCase.id, customerId: pixel.id }) }
    );
    const failJson = await failRes.json();
    const pixelAfter = failJson.recallCase.customers.find((c: { id: string }) => c.id === pixel.id);
    expect(pixelAfter.shippedQty).toBe(70); // 수기 반품이 자동 차감되지 않음!
    expect(pixelAfter.confirmedTargetQty).toBeNull(); // 여전히 미확정!
    expect(pixelAfter.manualReturnRef).toBe("수기반품대장-2026-12-05");

    // AC-06: 회수 개시 후 다른 단위(2 CT) 출하 추가 -> scope-change 기록 & 최초 범위 보존
    await db.shipmentLine.create({
      data: {
        batchId: batch.id,
        lineNo: 4,
        sourceKey: "p2-s4-ct",
        shipDate: new Date("2026-12-22T00:00:00.000Z"),
        customerCode: "4248801732",
        customerName: "노블스",
        rawItemCode: "MKRIA00601A0",
        rawItemName: "INCLEAR VA 6P",
        ecountItemCode: "MKRIA00601A0",
        matched: true,
        qty: "2",
        unit: "CT",
        lotNo: "PILOT-170-LOT",
        lotId: lot.id,
        warehouseCode: "W-DIA",
      },
    });
    const scopeRes = await actualScopeRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${recallCase.id}/scope-changes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          changeType: "ADD_SHIPMENT",
          newScopeAsOfDate: "2026-12-23",
          reason: "개시 후 확인된 12/22 CT 출하 추가 반영",
        }),
      }),
      { params: Promise.resolve({ id: recallCase.id }) }
    );
    expect(scopeRes.status).toBe(201);
    const scopeJson = await scopeRes.json();
    // 최초 범위(170 EA only)와 변경 후 범위(EA 170 + CT 2)를 모두 조회 가능!
    expect(scopeJson.recallCase.initialScopeSnapshot.unitSummaries.length).toBe(1);
    expect(scopeJson.recallCase.summary.unitSummaries.length).toBe(2);
    expect(scopeJson.recallCase.scopeChanges.length).toBe(1);

    // AC-07 & AC-08: 식약처 신고 검토 + v1 확정본 생성 -> 입고 정정(-10 EA) -> v2 보완본 생성 + 제출 증빙 연결
    const revRes = await mfdsReviewsRoute.POST(
      authed("http://localhost/api/m7/mfds-reports/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          incidentId: incident.id,
          recallCaseId: recallCase.id,
          determination: "REPORTABLE",
          productCategory: "의료기기 2등급",
          formReference: "QA-RA 확인 양식 제1호",
          dueDate: "2026-12-30",
          dueDateBasis: "RA 담당자 법령 검토 회신(2026-12-23)",
          rationale: "포장 결함 관련 자발적 회수 신고 대상",
        }),
      })
    );
    expect(revRes.status).toBe(201);

    const snap1Res = await mfdsSnapshotsRoute.POST(
      authed("http://localhost/api/m7/mfds-reports/snapshots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          incidentId: incident.id,
          recallCaseId: recallCase.id,
          reportKind: "INITIAL_SUBMISSION",
          note: "1차 보고 자료 확정본",
        }),
      })
    );
    expect(snap1Res.status).toBe(201);
    const { snapshot: snap1 } = await snap1Res.json();
    expect(snap1.versionNo).toBe(1);
    expect(snap1.submitted).toBe(false); // 자료 생성만으로 제출 완료 아님! (AC-08)
    expect(snap1.payload.actualRecall.unitSummaries.find((u: { unit: string }) => u.unit === "EA").effectiveRecoveredQty).toBe(70);

    // AC-06 & AC-07: 입고 정정(-10 EA 역분개) -> 유효 회수 60 EA로 변경
    const corrRes = await actualReceiptsRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${recallCase.id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: "rcpt-nobles-corr-m10",
          customerTargetId: nobles.id,
          receivedOn: "2026-12-24",
          qty: -10,
          unit: "EA",
          warehouseName: "세종 창고 (W-SJ)",
          correctionOfId: r1Json.receipt.id,
          note: "파손 수량 10 EA 검수 제외 정정",
        }),
      }),
      { params: Promise.resolve({ id: recallCase.id }) }
    );
    expect(corrRes.status).toBe(201);

    // AC-06: 미회수 상태 종결 (사유 누락 시 400 -> 사유 입력 시 종결 + fullyRecovered=false)
    const badCloseCase = await actualCloseRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${recallCase.id}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ closureReason: "종결" }),
      }),
      { params: Promise.resolve({ id: recallCase.id }) }
    );
    expect(badCloseCase.status).toBe(400);

    const closeCaseRes = await actualCloseRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${recallCase.id}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          closureReason: "회수 기간 종료 및 잔여 수량 소비 확인",
          unrecoveredDisposition: "미회수 40 EA 소진 확인서 수령, 마이픽셀아트 공문 발송 완료",
        }),
      }),
      { params: Promise.resolve({ id: recallCase.id }) }
    );
    expect(closeCaseRes.status).toBe(200);
    const closedCaseJson = await closeCaseRes.json();
    expect(closedCaseJson.recallCase.status).toBe("CLOSED");
    expect(closedCaseJson.recallCase.fullyRecovered).toBe(false);

    // AC-07: 보완본 v2 생성 -> v1(70 EA)과 v2(60 EA) 각각 재현!
    const snap2Res = await mfdsSnapshotsRoute.POST(
      authed("http://localhost/api/m7/mfds-reports/snapshots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          incidentId: incident.id,
          recallCaseId: recallCase.id,
          reportKind: "SUPPLEMENTAL",
          note: "입고 정정 반영 보완본",
        }),
      })
    );
    expect(snap2Res.status).toBe(201);
    const { snapshot: snap2 } = await snap2Res.json();
    expect(snap2.versionNo).toBe(2);

    // AC-08: v2에 외부 제출 증빙 연결
    const subRes = await mfdsSubmissionsRoute.POST(
      authed(`http://localhost/api/m7/mfds-reports/snapshots/${snap2.id}/submissions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          submittedOn: "2026-12-25",
          submittedBy: "오혁진",
          receiptNo: "MFDS-2026-998877",
          evidenceRef: "/nas/ra/mfds_receipt_998877.pdf",
        }),
      }),
      { params: Promise.resolve({ id: snap2.id }) }
    );
    expect(subRes.status).toBe(201);

    // Re-query both snapshots and verify v1 is untouched (70 EA) while v2 reflects 60 EA + submitted=true
    const mfdsList = await (
      await mfdsReportsRoute.GET(authed(`http://localhost/api/m7/mfds-reports?incidentId=${incident.id}`))
    ).json();
    const s1 = mfdsList.snapshots.find((s: { versionNo: number }) => s.versionNo === 1);
    const s2 = mfdsList.snapshots.find((s: { versionNo: number }) => s.versionNo === 2);
    expect(s1.payload.actualRecall.unitSummaries.find((u: { unit: string }) => u.unit === "EA").effectiveRecoveredQty).toBe(70);
    expect(s1.submitted).toBe(false);
    expect(s2.payload.actualRecall.unitSummaries.find((u: { unit: string }) => u.unit === "EA").effectiveRecoveredQty).toBe(60);
    expect(s2.submitted).toBe(true);
    expect(s2.submissions[0].receiptNo).toBe("MFDS-2026-998877");

    // DB append-only trigger blocks UPDATE on MfdsReportSnapshot & ActualRecallReceipt
    await expect(
      admin.query(`UPDATE "${schema}"."MfdsReportSnapshot" SET note = 'tampered' WHERE id = $1`, [snap1.id])
    ).rejects.toThrow(/append-only/i);
    await expect(
      admin.query(`DELETE FROM "${schema}"."ActualRecallReceipt" WHERE id = $1`, [r1Json.receipt.id])
    ).rejects.toThrow(/append-only/i);
  });

  it("[리뷰 P1-1~P1-6 · P2 회귀] 예외입고 분리, 종결후 정정·메모 차단, 동시 중복키 200/충돌 409, 타회수건 제외 차단, 식약처 검증·내부검토 제출 차단", async () => {
    const lotA = await db.lot.create({
      data: {
        manufacturerCode: "DIA",
        itemCode: "MKRIA00601A0",
        rawLotNo: "REV-LOT-A",
        normalizedLotNo: "REV-LOT-A",
        createdBy: "wp09p2-master",
      },
    });
    const lotB = await db.lot.create({
      data: {
        manufacturerCode: "DIA",
        itemCode: "MKRIA00601A0",
        rawLotNo: "REV-LOT-B",
        normalizedLotNo: "REV-LOT-B",
        createdBy: "wp09p2-master",
      },
    });

    const batch = await db.shipmentReportBatch.create({
      data: {
        fileName: "rev_p1_p2.xlsx",
        fileSha256: "7".repeat(64),
        manufacturerCode: "DIA",
        uploadedBy: "wp09p2-master",
        lines: {
          create: [
            {
              lineNo: 1,
              sourceKey: "rev-lotA-60",
              shipDate: new Date("2026-12-20T00:00:00.000Z"),
              customerCode: "4248801732",
              customerName: "노블스",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "60",
              unit: "EA",
              lotNo: "REV-LOT-A",
              lotId: lotA.id,
              warehouseCode: "W-DIA",
            },
            {
              lineNo: 2,
              sourceKey: "rev-lotB-50",
              shipDate: new Date("2026-12-20T00:00:00.000Z"),
              customerCode: "4248801732",
              customerName: "노블스",
              rawItemCode: "MKRIA00601A0",
              rawItemName: "INCLEAR VA 6P",
              ecountItemCode: "MKRIA00601A0",
              matched: true,
              qty: "50",
              unit: "EA",
              lotNo: "REV-LOT-B",
              lotId: lotB.id,
              warehouseCode: "W-DIA",
            },
          ],
        },
      },
      include: { lines: true },
    });
    const lotBLine = batch.lines.find((l) => l.sourceKey === "rev-lotB-50")!;

    // 사건 A + 사건 B 생성
    const { incident: incA } = await (
      await incidentsRoute.POST(
        authed("http://localhost/api/m7/unreleased-incidents", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lotId: lotA.id, incidentType: "QUALITY_DEFECT", description: "리뷰 회귀 사건 A" }),
        })
      )
    ).json();
    const { incident: incB } = await (
      await incidentsRoute.POST(
        authed("http://localhost/api/m7/unreleased-incidents", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lotId: lotB.id, incidentType: "QUALITY_DEFECT", description: "리뷰 회귀 사건 B" }),
        })
      )
    ).json();

    // P1-4: 종결 후 일반 메모가 closureReason을 덮어쓰지 않음!
    await incidentEventsRoute.POST(
      authed(`http://localhost/api/m7/unreleased-incidents/${incB.id}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "CLOSED",
          title: "최초 종결",
          content: "종결 완료",
          impactScopeSummary: "LOT B 한정",
          investigationSummary: "단순 오인",
          actionSummary: "이상 없음 확인",
          unresolvedDisposition: "미완료 없음",
          closureReason: "최초 종결 사유 고정",
        }),
      }),
      { params: Promise.resolve({ id: incB.id }) }
    );
    const postMemoRes = await incidentEventsRoute.POST(
      authed(`http://localhost/api/m7/unreleased-incidents/${incB.id}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "INVESTIGATION_NOTE",
          title: "후속 참고 메모",
          content: "후속 메모가 종결 사유를 덮어쓰면 안됨",
        }),
      }),
      { params: Promise.resolve({ id: incB.id }) }
    );
    expect(postMemoRes.status).toBe(201);
    expect((await postMemoRes.json()).incident.closureReason).toBe("최초 종결 사유 고정");

    // 실제 회수 A (lotA 60 EA) & 실제 회수 B (lotB 50 EA) 개시
    const { recallCase: caseA } = await (
      await actualRecallsRoute.POST(
        authed("http://localhost/api/m7/actual-recalls", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            incidentId: incA.id,
            lotId: lotA.id,
            initiatedOn: "2026-12-23",
            scopeAsOfDate: "2026-12-23",
            initiationReason: "회귀 A",
          }),
        })
      )
    ).json();
    const { recallCase: caseB } = await (
      await actualRecallsRoute.POST(
        authed("http://localhost/api/m7/actual-recalls", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            incidentId: incB.id,
            lotId: lotB.id,
            initiatedOn: "2026-12-23",
            scopeAsOfDate: "2026-12-23",
            initiationReason: "회귀 B",
          }),
        })
      )
    ).json();

    const custA = caseA.customers[0];
    const custB = caseB.customers[0];

    // P1-5: caseA에서 타 회수 건(caseB)의 custB 제외 시도 -> 404 차단!
    const crossExclude = await actualScopeRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/scope-changes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          changeType: "EXCLUDE_TARGET",
          excludeCustomerTargetId: custB.id,
          reason: "타 회수건 제외 시도",
        }),
      }),
      { params: Promise.resolve({ id: caseA.id }) }
    );
    expect(crossExclude.status).toBe(404);

    // custA 대상량 60 EA 확정
    await actualCustomerRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/customers/${custA.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventType: "QTY_CONFIRMED", confirmedTargetQty: 60, note: "60 EA 확정" }),
      }),
      { params: Promise.resolve({ id: caseA.id, customerId: custA.id }) }
    );

    // P1-1: 다른 LOT(lotBLine)의 sourceShipmentLineId로 60 EA 입고 -> isException=true, 유효 회수 0 EA, fullyRecovered=false!
    const badSrcRes = await actualReceiptsRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: "p1-1-bad-src",
          customerTargetId: custA.id,
          receivedOn: "2026-12-23",
          qty: 60,
          unit: "EA",
          warehouseName: "세종 창고",
          sourceShipmentLineId: lotBLine.id,
        }),
      }),
      { params: Promise.resolve({ id: caseA.id }) }
    );
    const badSrcJson = await badSrcRes.json();
    expect(badSrcJson.receipt.isException).toBe(true);
    expect(badSrcJson.recallCase.customers[0].effectiveRecoveredQty).toBe(0);
    expect(badSrcJson.recallCase.customers[0].exceptionReceiptQty).toBe(60);
    expect(badSrcJson.recallCase.fullyRecovered).toBe(false);

    // 추가 P1-1: 예외 입고(60 EA)를 -10 EA 역분개하면 예외 50 EA · 유효 회수 0 EA · 미회수 60 EA 유지!
    const exCorrRes = await actualReceiptsRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: "p1-1-ex-corr-m10",
          customerTargetId: custA.id,
          receivedOn: "2026-12-23",
          qty: -10,
          unit: "EA",
          warehouseName: "세종 창고",
          correctionOfId: badSrcJson.receipt.id,
          note: "예외 입고 10 EA 역분개 정정",
        }),
      }),
      { params: Promise.resolve({ id: caseA.id }) }
    );
    expect(exCorrRes.status).toBe(201);
    const exCorrJson = await exCorrRes.json();
    expect(exCorrJson.receipt.isException).toBe(true);
    expect(exCorrJson.recallCase.customers[0].exceptionReceiptQty).toBe(50);
    expect(exCorrJson.recallCase.customers[0].effectiveRecoveredQty).toBe(0);
    expect(exCorrJson.recallCase.customers[0].unrecoveredQty).toBe(60);

    // P1-3: 동일 idempotencyKey 동시 요청 -> 201 1건 + 200 duplicate 1건 (409 에러 금지!), 다른 페이로드는 409!
    const concurrentPayload = {
      idempotencyKey: "p1-3-concurrent-key",
      customerTargetId: custA.id,
      receivedOn: "2026-12-23",
      qty: 20,
      unit: "EA",
      warehouseName: "세종 창고",
    };
    const [c1, c2] = await Promise.all([
      actualReceiptsRoute.POST(
        authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/receipts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(concurrentPayload),
        }),
        { params: Promise.resolve({ id: caseA.id }) }
      ),
      actualReceiptsRoute.POST(
        authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/receipts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(concurrentPayload),
        }),
        { params: Promise.resolve({ id: caseA.id }) }
      ),
    ]);
    expect([c1.status, c2.status].sort()).toEqual([200, 201]);

    const mismatchKeyRes = await actualReceiptsRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...concurrentPayload, qty: 25 }),
      }),
      { params: Promise.resolve({ id: caseA.id }) }
    );
    expect(mismatchKeyRes.status).toBe(409);

    // P1-2: 존재하지 않는 원본 ID 정정 -> 404, 원본(20 EA) 초과 음수 정정(-100 EA) -> 400, 종결 후 정정 -> 409!
    const badOrigRes = await actualReceiptsRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: "p1-2-bad-orig",
          customerTargetId: custA.id,
          receivedOn: "2026-12-23",
          qty: -10,
          unit: "EA",
          warehouseName: "세종 창고",
          correctionOfId: "non-existent-id",
        }),
      }),
      { params: Promise.resolve({ id: caseA.id }) }
    );
    expect(badOrigRes.status).toBe(404);

    const validRcptId = (await (c1.status === 201 ? c1 : c2).json()).receipt.id;
    const exceedCorrRes = await actualReceiptsRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: "p1-2-exceed-corr",
          customerTargetId: custA.id,
          receivedOn: "2026-12-23",
          qty: -100,
          unit: "EA",
          warehouseName: "세종 창고",
          correctionOfId: validRcptId,
        }),
      }),
      { params: Promise.resolve({ id: caseA.id }) }
    );
    expect(exceedCorrRes.status).toBe(400);

    // caseA 종결 후 정정 시도 -> 409 RECALL_CASE_CLOSED!
    await actualCloseRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ closureReason: "종결", unrecoveredDisposition: "미회수 사유 기록" }),
      }),
      { params: Promise.resolve({ id: caseA.id }) }
    );
    const afterCloseCorr = await actualReceiptsRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: "p1-2-after-close",
          customerTargetId: custA.id,
          receivedOn: "2026-12-24",
          qty: -5,
          unit: "EA",
          warehouseName: "세종 창고",
          correctionOfId: validRcptId,
        }),
      }),
      { params: Promise.resolve({ id: caseA.id }) }
    );
    expect(afterCloseCorr.status).toBe(409);

    // 추가 P1-2: 종결된 caseA에서 고객 대상량 변경 및 범위 변경 시도 -> 모두 409 RECALL_CASE_CLOSED 차단!
    const afterCloseCust = await actualCustomerRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/customers/${custA.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "QTY_CONFIRMED",
          confirmedTargetQty: 10,
          note: "종결 후 대상량 변경 시도",
        }),
      }),
      { params: Promise.resolve({ id: caseA.id, customerId: custA.id }) }
    );
    expect(afterCloseCust.status).toBe(409);

    const afterCloseScope = await actualScopeRoute.POST(
      authed(`http://localhost/api/m7/actual-recalls/${caseA.id}/scope-changes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          changeType: "EXCLUDE_TARGET",
          excludeCustomerTargetId: custA.id,
          reason: "종결 후 범위 제외 시도",
        }),
      }),
      { params: Promise.resolve({ id: caseA.id }) }
    );
    expect(afterCloseScope.status).toBe(409);

    // P1-6: 존재하지 않는 recallCaseId로 식약처 확정본 생성 -> 404 차단!
    const badSnapRes = await mfdsSnapshotsRoute.POST(
      authed("http://localhost/api/m7/mfds-reports/snapshots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          incidentId: incA.id,
          recallCaseId: "non-existent-case-id",
          reportKind: "INITIAL_SUBMISSION",
        }),
      })
    );
    expect(badSnapRes.status).toBe(404);

    // P2: INTERNAL_REVIEW 확정본에 외부 제출 등록 -> 400 차단! INITIAL_SUBMISSION 동일 접수 증빙 재시도 -> 200 duplicate!
    const internalSnap = await (
      await mfdsSnapshotsRoute.POST(
        authed("http://localhost/api/m7/mfds-reports/snapshots", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            incidentId: incA.id,
            recallCaseId: caseA.id,
            reportKind: "INTERNAL_REVIEW",
          }),
        })
      )
    ).json();
    const internalSubRes = await mfdsSubmissionsRoute.POST(
      authed(`http://localhost/api/m7/mfds-reports/snapshots/${internalSnap.snapshot.id}/submissions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          submittedOn: "2026-12-25",
          receiptNo: "MFDS-INT-001",
          evidenceRef: "/nas/ra/int.pdf",
        }),
      }),
      { params: Promise.resolve({ id: internalSnap.snapshot.id }) }
    );
    expect(internalSubRes.status).toBe(400);

    const officialSnap = await (
      await mfdsSnapshotsRoute.POST(
        authed("http://localhost/api/m7/mfds-reports/snapshots", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            incidentId: incA.id,
            recallCaseId: caseA.id,
            reportKind: "INITIAL_SUBMISSION",
          }),
        })
      )
    ).json();
    const subPayload = {
      submittedOn: "2026-12-25",
      receiptNo: "MFDS-OFF-001",
      evidenceRef: "/nas/ra/off_001.pdf",
    };
    const sub1 = await mfdsSubmissionsRoute.POST(
      authed(`http://localhost/api/m7/mfds-reports/snapshots/${officialSnap.snapshot.id}/submissions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(subPayload),
      }),
      { params: Promise.resolve({ id: officialSnap.snapshot.id }) }
    );
    expect(sub1.status).toBe(201);
    const sub2 = await mfdsSubmissionsRoute.POST(
      authed(`http://localhost/api/m7/mfds-reports/snapshots/${officialSnap.snapshot.id}/submissions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(subPayload),
      }),
      { params: Promise.resolve({ id: officialSnap.snapshot.id }) }
    );
    expect(sub2.status).toBe(200);
    expect((await sub2.json()).duplicate).toBe(true);
  });
});
