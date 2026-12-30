import ExcelJS from "exceljs";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";
import {
  NOV_2026_HOMETAX_INVOICES,
  NOV_2026_LINES,
} from "../scripts/generate-nov2026-fixtures";
import { SEED_COMPANY_PROFILE, SEED_VENDORS } from "../prisma/seed-data";
const temp = await vi.hoisted(async () => {
  const { createTempSchema } = await import("./support/temp-schema");
  return createTempSchema("q02_q10_closing");
});

const { prisma } = await import("@/lib/prisma");
const closingMod = await import("@/modules/closing");
const { formatBizNo, normalizeBizNoDigits } = await import("@/modules/master");
const periodsRoute = await import("@/app/api/closing/periods/route");
const reconcileRoute = await import("@/app/api/closing/periods/[id]/reconcile/route");
const confirmRoute = await import("@/app/api/closing/periods/[id]/confirm/route");
const exportDraftRoute = await import("@/app/api/closing/periods/[id]/export-draft/route");
const uploadInternalRoute = await import("@/app/api/closing/periods/[id]/upload-internal/route");
const uploadEcountRoute = await import("@/app/api/closing/periods/[id]/upload-ecount/route");
const allocationsRoute = await import("@/app/api/allocations/route");

function makeSessionHeaders(extra: Record<string, string> = {}): Record<string, string> {
  process.env.M7_USERS = "closing-auditor:test-password-1234:MASTER";
  process.env.M7_SESSION_SECRET =
    process.env.M7_SESSION_SECRET || "test-closing-q02-secret-key-0123456789";
  const token = createM7SessionToken("closing-auditor", "MASTER");
  return {
    cookie: `${M7_SESSION_COOKIE}=${token}`,
    ...extra,
  };
}

async function buildSimpleInternalExcelBuffer(vendorName: string, supplyAmount: number) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("내부매입");
  ws.addRow(["업체명", "품목명", "규격", "수량", "단가", "공급가액", "세액", "합계", "유무상"]);
  const vat = Math.floor(supplyAmount * 0.1);
  ws.addRow([vendorName, "단상자", "ea", 100, supplyAmount / 100, supplyAmount, vat, supplyAmount + vat, "유상"]);
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

describe("Q03 (GAP-04): 부자재 회차 2자 대사 고정 — ECOUNT 0·1·11행 결과 불변 및 명시적 3자 분리", () => {
  it("TWO_WAY 고정 시 참고용 ECOUNT 구매행 0행·1행·11행(CIT 10 + 비타네이쳐 1)에서 2자 대사 결과가 완전히 동일하다", () => {
    const now = new Date();
    const vendors = SEED_VENDORS.map((v, idx) => {
      const digits = normalizeBizNoDigits(v.businessRegNo);
      return {
        id: `v-${idx + 1}`,
        code: v.code,
        ecountVendorCode: v.code,
        name: v.name,
        legalName: v.legalName,
        businessRegNo: formatBizNo(digits),
        businessRegNoDigits: digits,
        aliases: v.aliases,
        taxType: v.taxType,
        billingBasis: v.billingBasis ?? "DELIVERY",
        bankName: v.bankName ?? null,
        accountNo: v.accountNo ?? null,
        accountHolder: v.accountHolder ?? null,
        contactPhone: null,
        contactEmail: null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      };
    });

    const internalLines = NOV_2026_LINES.map((l) => {
      const supply = BigInt(Math.round(l.quantity * l.unitPrice));
      const vat = l.zeroRated ? 0n : BigInt(Math.round(Number(supply) * 0.1));
      return {
        vendorId: null,
        vendorNameRaw: l.vendor.replace(/\n/g, ""),
        businessRegNoRaw: l.bizNo,
        supplyAmount: supply,
        vatAmount: vat,
        totalAmount: supply + vat,
        taxType: (l.zeroRated ? "ZERO_RATED" : "TAXABLE") as "ZERO_RATED" | "TAXABLE",
      };
    });

    const hometaxInvoices = NOV_2026_HOMETAX_INVOICES.map((inv) => ({
      vendorId: null,
      vendorNameRaw: inv.supplierName,
      businessRegNoRaw: inv.supplierBizNo,
      supplyAmount: BigInt(inv.supplyAmount),
      vatAmount: BigInt(inv.vatAmount),
      totalAmount: BigInt(inv.totalAmount),
      taxType: (inv.vatAmount === 0 ? "ZERO_RATED" : "TAXABLE") as "ZERO_RATED" | "TAXABLE",
      approvalNo: inv.approvalNo,
      issueDate: inv.issueDate,
      buyerAddress: inv.buyerAddress,
    }));

    const oneSyntheticRow = [
      {
        vendorId: null,
        vendorNameRaw: "합성참고업체",
        businessRegNoRaw: "999-88-77777",
        supplyAmount: 500_000n,
        vatAmount: 50_000n,
        totalAmount: 550_000n,
      },
    ];

    // Spec 5장 #9: 씨아이티 10건 + 비타네이쳐 1건 = 11건
    const elevenEcountRows = [
      ...Array.from({ length: 10 }, (_, i) => ({
        vendorId: null,
        vendorNameRaw: "씨아이티",
        businessRegNoRaw: "123-45-67890",
        supplyAmount: BigInt((i + 1) * 100_000),
        vatAmount: BigInt((i + 1) * 10_000),
        totalAmount: BigInt((i + 1) * 110_000),
      })),
      {
        vendorId: null,
        vendorNameRaw: "비타네이쳐",
        businessRegNoRaw: null,
        supplyAmount: 1_234_567n,
        vatAmount: 0n,
        totalAmount: 1_234_567n,
      },
    ];

    const res0 = closingMod.reconcileThreeWay({
      vendors,
      internalLines,
      ecountLines: [],
      hometaxInvoices,
      mode: "TWO_WAY",
      targetYearMonth: "2026-11",
      companyProfile: SEED_COMPANY_PROFILE,
    });
    const res1 = closingMod.reconcileThreeWay({
      vendors,
      internalLines,
      ecountLines: oneSyntheticRow,
      hometaxInvoices,
      mode: "TWO_WAY",
      targetYearMonth: "2026-11",
      companyProfile: SEED_COMPANY_PROFILE,
    });
    const res11 = closingMod.reconcileThreeWay({
      vendors,
      internalLines,
      ecountLines: elevenEcountRows,
      hometaxInvoices,
      mode: "TWO_WAY",
      targetYearMonth: "2026-11",
      companyProfile: SEED_COMPANY_PROFILE,
    });

    expect(res0.mode).toBe("TWO_WAY");
    expect(res1).toEqual(res0);
    expect(res11).toEqual(res0);
    expect(res11.vendorCount).toBe(10);
    expect(res11.matchedCount).toBe(10);
  });
});

describe.skipIf(!temp)("Q02 · Q03 · Q08 · Q09 · Q10: 마감 API 경계 및 잠금·중복·기안 출력 통합 검증", () => {
  let vendorId = "";

  beforeAll(async () => {
    const v = await prisma.vendor.create({
      data: {
        code: "V-QTEST",
        name: "좋은상자",
        legalName: "(주)좋은상자",
        businessRegNo: "123-81-55555",
        businessRegNoDigits: "1238155555",
        taxType: "TAXABLE",
      },
    });
    vendorId = v.id;
  });

  afterAll(async () => {
    await temp?.drop();
  });

  it("Q10 (SRC-CLS-008): 빈 DRAFT 회차에서 GET export-draft는 409 NOT_RECONCILED로 거절하고 상태·대사결과를 변경하지 않는다", async () => {
    const period = await closingMod.createOrGetClosingPeriod("2027-02");
    expect(period.status).toBe("DRAFT");

    const req = new NextRequest(`http://localhost:3001/api/closing/periods/${period.id}/export-draft`, {
      method: "GET",
      headers: makeSessionHeaders(),
    });
    const res = await exportDraftRoute.GET(req, { params: Promise.resolve({ id: period.id }) });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("NOT_RECONCILED");

    const after = await prisma.closingPeriod.findUniqueOrThrow({
      where: { id: period.id },
      include: { reconciliationResults: true, exceptions: true },
    });
    expect(after.status).toBe("DRAFT");
    expect(after.reconciledAt).toBeNull();
    expect(after.reconciliationResults).toHaveLength(0);
    expect(after.exceptions).toHaveLength(0);
  });

  it("Q03 (GAP-04): DB 회차(기본 TWO_WAY)에 합성 ECOUNT 구매행 1줄을 넣어도 THREE_WAY로 바뀌지 않으며, 확정 전 ECOUNT 제거가 가능하다", async () => {
    const period = await closingMod.createOrGetClosingPeriod("2027-01");
    await prisma.internalPurchaseLine.create({
      data: {
        periodId: period.id,
        vendorId,
        vendorNameRaw: "좋은상자",
        businessRegNoRaw: "123-81-55555",
        itemName: "단상자",
        quantity: 100,
        unitPrice: 1000,
        supplyAmount: 100_000n,
        vatAmount: 10_000n,
        totalAmount: 110_000n,
      },
    });
    await prisma.hometaxInvoice.create({
      data: {
        periodId: period.id,
        vendorId,
        approvalNo: "20270131-0001",
        officialApprovalNo: "20270131-0001",
        issueDate: "2027-01-31",
        supplierBizNo: "123-81-55555",
        supplierName: "좋은상자",
        supplyAmount: 100_000n,
        vatAmount: 10_000n,
        totalAmount: 110_000n,
      },
    });
    // 합성 ECOUNT 구매 1행 추가
    await prisma.ecountPurchaseLine.create({
      data: {
        periodId: period.id,
        vendorNameRaw: "합성오입력업체",
        itemName: "합성품목",
        quantity: 1,
        unitPrice: 50000,
        supplyAmount: 50_000n,
        vatAmount: 5_000n,
        totalAmount: 55_000n,
      },
    });

    const summary = await closingMod.runPeriodReconciliation(period.id);
    expect(summary.mode).toBe("TWO_WAY");
    expect(summary.vendorCount).toBe(1);
    expect(summary.matchedCount).toBe(1);
    expect(summary.exceptionVendorCount).toBe(0);

    // 확정 전 오입력 ECOUNT 제거 성공
    const delReq = new NextRequest(`http://localhost:3001/api/closing/periods/${period.id}/upload-ecount`, {
      method: "DELETE",
      headers: makeSessionHeaders(),
    });
    const delRes = await uploadEcountRoute.DELETE(delReq, {
      params: Promise.resolve({ id: period.id }),
    });
    expect(delRes.status).toBe(200);
    expect(await prisma.ecountPurchaseLine.count({ where: { periodId: period.id } })).toBe(0);
  });

  it("Q02 · Q08 (PC-04 · SRC-CLS-002): CLOSED 확정 후 재업로드·재대사·ECOUNT제거·배분변경은 모두 409 PERIOD_LOCKED, 재확정은 200 멱등, 동일 월 POST는 201 동일 ID로 확정 결과 보존", async () => {
    const ym = "2026-11";
    const postPeriodReq1 = new NextRequest("http://localhost:3001/api/closing/periods", {
      method: "POST",
      headers: makeSessionHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ yearMonth: ym }),
    });
    const resP1 = await periodsRoute.POST(postPeriodReq1);
    expect(resP1.status).toBe(201);
    const p1 = (await resP1.json()).period;

    await prisma.internalPurchaseLine.create({
      data: {
        periodId: p1.id,
        vendorId,
        vendorNameRaw: "좋은상자",
        businessRegNoRaw: "123-81-55555",
        itemName: "단상자",
        quantity: 100,
        unitPrice: 2000,
        supplyAmount: 200_000n,
        vatAmount: 20_000n,
        totalAmount: 220_000n,
      },
    });
    await prisma.hometaxInvoice.create({
      data: {
        periodId: p1.id,
        vendorId,
        approvalNo: "20261130-Q02-1",
        officialApprovalNo: "20261130-Q02-1",
        issueDate: "2026-11-30",
        supplierBizNo: "123-81-55555",
        supplierName: "좋은상자",
        supplyAmount: 200_000n,
        vatAmount: 20_000n,
        totalAmount: 220_000n,
      },
    });

    // 대사 → 확정
    await reconcileRoute.POST(
      new NextRequest(`http://localhost:3001/api/closing/periods/${p1.id}/reconcile`, {
        method: "POST",
        headers: makeSessionHeaders(),
      }),
      { params: Promise.resolve({ id: p1.id }) }
    );

    const confirmRes1 = await confirmRoute.POST(
      new NextRequest(`http://localhost:3001/api/closing/periods/${p1.id}/confirm`, {
        method: "POST",
        headers: makeSessionHeaders(),
      }),
      { params: Promise.resolve({ id: p1.id }) }
    );
    expect(confirmRes1.status).toBe(200);
    const confirmedPeriod = await prisma.closingPeriod.findUniqueOrThrow({ where: { id: p1.id } });
    expect(confirmedPeriod.status).toBe("CLOSED");
    expect(confirmedPeriod.confirmedBy).toBe("closing-auditor");
    const lockedConfirmedAt = confirmedPeriod.confirmedAt;
    expect(lockedConfirmedAt).toBeInstanceOf(Date);

    // 재확정 200 멱등 유지
    const confirmRes2 = await confirmRoute.POST(
      new NextRequest(`http://localhost:3001/api/closing/periods/${p1.id}/confirm`, {
        method: "POST",
        headers: makeSessionHeaders(),
      }),
      { params: Promise.resolve({ id: p1.id }) }
    );
    expect(confirmRes2.status).toBe(200);
    expect((await confirmRes2.json()).alreadyClosed).toBe(true);

    // 1) CLOSED에서 재대사 -> 409 PERIOD_LOCKED (기존 400 결함 수정)
    const reconLockedRes = await reconcileRoute.POST(
      new NextRequest(`http://localhost:3001/api/closing/periods/${p1.id}/reconcile`, {
        method: "POST",
        headers: makeSessionHeaders(),
      }),
      { params: Promise.resolve({ id: p1.id }) }
    );
    expect(reconLockedRes.status).toBe(409);
    expect((await reconLockedRes.json()).code).toBe("PERIOD_LOCKED");

    // 2) CLOSED에서 내부명세 재업로드 -> 409 PERIOD_LOCKED (기존 400 결함 수정)
    const fd = new FormData();
    const xlsxBuf = await buildSimpleInternalExcelBuffer("좋은상자", 999_000);
    fd.append("file", new File([xlsxBuf], "internal.xlsx"));
    const uploadLockedRes = await uploadInternalRoute.POST(
      new NextRequest(`http://localhost:3001/api/closing/periods/${p1.id}/upload-internal`, {
        method: "POST",
        headers: makeSessionHeaders(),
        body: fd,
      }),
      { params: Promise.resolve({ id: p1.id }) }
    );
    expect(uploadLockedRes.status).toBe(409);
    expect((await uploadLockedRes.json()).code).toBe("PERIOD_LOCKED");

    // 3) CLOSED에서 ECOUNT 제거 -> 409 PERIOD_LOCKED
    const delEcountLockedRes = await uploadEcountRoute.DELETE(
      new NextRequest(`http://localhost:3001/api/closing/periods/${p1.id}/upload-ecount`, {
        method: "DELETE",
        headers: makeSessionHeaders(),
      }),
      { params: Promise.resolve({ id: p1.id }) }
    );
    expect(delEcountLockedRes.status).toBe(409);
    expect((await delEcountLockedRes.json()).code).toBe("PERIOD_LOCKED");

    // 4) CLOSED에서 배분 변경 -> 409 PERIOD_LOCKED
    const allocLockedRes = await allocationsRoute.POST(
      new NextRequest("http://localhost:3001/api/allocations", {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ action: "run", yearMonth: ym }),
      })
    );
    expect(allocLockedRes.status).toBe(409);
    expect((await allocLockedRes.json()).code).toBe("PERIOD_LOCKED");

    // 5) Q08: 동일 월 POST 재요청 -> 201, 기존 ID 동일, 회차 1개, 기존 확정 결과(CLOSED·confirmedBy·confirmedAt·원본) 보존
    const postPeriodReq2 = new NextRequest("http://localhost:3001/api/closing/periods", {
      method: "POST",
      headers: makeSessionHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ yearMonth: ym }),
    });
    const resP2 = await periodsRoute.POST(postPeriodReq2);
    expect(resP2.status).toBe(201);
    const p2 = (await resP2.json()).period;
    expect(p2.id).toBe(p1.id);
    expect(await prisma.closingPeriod.count({ where: { yearMonth: ym } })).toBe(1);

    const preserved = await prisma.closingPeriod.findUniqueOrThrow({
      where: { id: p1.id },
      include: { internalLines: true, reconciliationResults: true },
    });
    expect(preserved.status).toBe("CLOSED");
    expect(preserved.confirmedBy).toBe("closing-auditor");
    expect(preserved.confirmedAt?.toISOString()).toBe(lockedConfirmedAt?.toISOString());
    expect(preserved.internalLines).toHaveLength(1);
    expect(preserved.internalLines[0].supplyAmount).toBe(200_000n);
    expect(preserved.reconciliationResults).toHaveLength(1);
  });

  it("Q09 (SRC-ALC-004): 초과 배분은 자동 확정되지 않고 PROPOSED로 보류되며, 사유 없는 수동 확정은 409, 사유가 있으면 사유·확정자 기록 및 이중 확정 금지", async () => {
    const ym = "2027-03";
    const po = await prisma.purchaseOrder.create({
      data: {
        poNumber: "PO-Q09-001",
        vendorId,
        orderDate: "2027-03-05",
        lines: {
          create: [
            {
              lineCode: "PO-Q09-001-1",
              itemName: "좋은상자 단상자",
              unit: "ea",
              orderQty: 100,
              unitPrice: 1000,
            },
          ],
        },
      },
      include: { lines: true },
    });
    const poLine = po.lines[0];

    const stmt = await prisma.vendorStatement.create({
      data: {
        yearMonth: ym,
        vendorId,
        vendorNameRaw: "좋은상자",
        sourceFileName: "q09_stmt.xlsx",
        lines: {
          create: [
            {
              yearMonth: ym,
              vendorId,
              vendorNameRaw: "좋은상자",
              rawItemName: "좋은상자 단상자",
              unit: "ea",
              billedQty: 120,
              billedUnitPrice: 1000,
              billedSupplyAmount: 120_000n,
              billedVatAmount: 12_000n,
              billedTotalAmount: 132_000n,
            },
            {
              yearMonth: ym,
              vendorId,
              vendorNameRaw: "좋은상자",
              rawItemName: "좋은상자 단상자",
              unit: "ea",
              billedQty: 50,
              billedUnitPrice: 1000,
              billedSupplyAmount: 50_000n,
              billedVatAmount: 5_000n,
              billedTotalAmount: 55_000n,
            },
          ],
        },
      },
      include: { lines: { orderBy: { billedQty: "desc" } } },
    });

    // 자동 매칭 실행 -> 120개 초과분은 AUTO가 아니라 PROPOSED로 보류됨
    const runRes = await allocationsRoute.POST(
      new NextRequest("http://localhost:3001/api/allocations", {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ action: "run", yearMonth: ym }),
      })
    );
    expect(runRes.status).toBe(200);

    const allocs = await prisma.allocation.findMany({
      where: { yearMonth: ym },
      orderBy: { statementQty: "desc" },
    });
    const overAlloc = allocs.find((a) => Number(a.statementQty) === 120)!;
    const secondAlloc = allocs.find((a) => Number(a.statementQty) === 50)!;
    expect(overAlloc.status).toBe("PROPOSED");

    // 사유 없는 초과 확정은 409
    const noReasonRes = await allocationsRoute.POST(
      new NextRequest("http://localhost:3001/api/allocations", {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          action: "decide",
          allocationId: overAlloc.id,
          decision: "CONFIRM",
          poLineId: poLine.id,
        }),
      })
    );
    expect(noReasonRes.status).toBe(409);

    // 사유가 있는 수동 초과 확정은 허용되고 사유·확정자가 기록됨
    const withReasonRes = await allocationsRoute.POST(
      new NextRequest("http://localhost:3001/api/allocations", {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          action: "decide",
          allocationId: overAlloc.id,
          decision: "CONFIRM",
          poLineId: poLine.id,
          overrideReason: "제작 여유분 20개 유상 인수 합의",
        }),
      })
    );
    expect(withReasonRes.status).toBe(200);
    const updatedOver = await prisma.allocation.findUniqueOrThrow({ where: { id: overAlloc.id } });
    expect(updatedOver.status).toBe("CONFIRMED");
    expect(updatedOver.decidedBy).toBe("closing-auditor");
    expect(updatedOver.explanation).toContain("제작 여유분 20개 유상 인수 합의");

    // 이미 잔량이 소진된 같은 발주행에 추가 줄을 사유 없이 이중 확정하려 하면 409로 차단
    const doubleConfirmRes = await allocationsRoute.POST(
      new NextRequest("http://localhost:3001/api/allocations", {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          action: "decide",
          allocationId: secondAlloc.id,
          decision: "CONFIRM",
          poLineId: poLine.id,
        }),
      })
    );
    expect(doubleConfirmRes.status).toBe(409);
    expect(stmt.lines).toHaveLength(2);
  });

  it("Q11 (SRC-CLS-001 · SYS-AUTH-002): 미인증 401과 빈 목록을 구분하고 로그인 쿠키 발급 즉시 회차 목록을 반환하며, 셸·워크벤치가 세션 전환 시 상태를 초기화한다", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const authSessionRoute = await import("@/app/api/m7/auth/session/route");

    await prisma.closingPeriod.upsert({
      where: { yearMonth: "2027-06" },
      update: {},
      create: { yearMonth: "2027-06", title: "2027년 6월 부자재 매입 마감", status: "DRAFT" },
    });

    // 1) 미인증 조회 → 빈 배열이 아니라 401 UNAUTHENTICATED 반환
    const unauthRes = await periodsRoute.GET(
      new NextRequest("http://localhost:3001/api/closing/periods")
    );
    expect(unauthRes.status).toBe(401);

    // 2) 로그인 API 호출 → m7_session 쿠키 발급 직후 GET /api/closing/periods 즉시 200 조회
    const loginRes = await authSessionRoute.POST(
      new Request("http://localhost:3001/api/m7/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          userId: "closing-auditor",
          password: "test-password-1234",
        }),
      })
    );
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("m7_session=");
    const cookiePair = setCookie.split(";")[0];

    const authedRes = await periodsRoute.GET(
      new NextRequest("http://localhost:3001/api/closing/periods", {
        headers: { cookie: cookiePair },
      })
    );
    expect(authedRes.status).toBe(200);
    const authedData = await authedRes.json();
    expect(authedData.periods.length).toBeGreaterThanOrEqual(1);
    expect(
      authedData.periods.some((p: { yearMonth: string }) => p.yearMonth === "2027-06")
    ).toBe(true);

    // 3) WettrustAppShell ↔ ClosingWorkbench 세션 동기화·초기화 계약 검증
    const shellSrc = readFileSync(
      join(process.cwd(), "src/components/layout/WettrustAppShell.tsx"),
      "utf8"
    );
    const wbSrc = readFileSync(
      join(process.cwd(), "src/components/ClosingWorkbench.tsx"),
      "utf8"
    );
    expect(shellSrc).toContain("onAuthChange?: (auth: ShellAuthState) => void");
    expect(wbSrc).toContain("onAuthChange={setSessionAuth}");
    expect(wbSrc).toContain('setPeriodsLoadState("unauthenticated")');
    expect(wbSrc).toContain('setPeriodsLoadState("error")');
    expect(wbSrc).toContain('setPeriodsLoadState("ready")');
  });
});
