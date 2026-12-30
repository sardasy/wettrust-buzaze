import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import ExcelJS from "exceljs";

const temp = await vi.hoisted(async () => {
  process.env.M7_SESSION_SECRET =
    "test-secret-for-fix-stmt-month-and-bundle-guard-32-chars";
  process.env.M7_USERS = "fix-auditor:test-password-1234:MASTER";
  const { createTempSchema } = await import("./support/temp-schema");
  const t = await createTempSchema("fix_stmt_bundle");
  if (!t) throw new Error("테스트용 임시 스키마 생성에 실패했습니다.");
  process.env.DATABASE_URL = t.url;
  return t;
});

const { prisma } = await import("@/lib/prisma");
const { createM7SessionToken, M7_SESSION_COOKIE } = await import(
  "@/lib/m7-session"
);
const statementsRoute = await import("@/app/api/statements/route");
const evidenceRoute = await import("@/app/api/evidence/route");
const billingRequestsRoute = await import("@/app/api/billing-requests/route");
const verifyInvoiceRoute = await import(
  "@/app/api/billing-requests/[id]/verify-invoice/route"
);
const bundlePdfRoute = await import(
  "@/app/api/billing-requests/bundle-pdf/route"
);
const { buildSimpleTextPdf } = await import(
  "@/modules/billing-request/pdf-bundle"
);

function authHeaders(extra: Record<string, string> = {}) {
  const token = createM7SessionToken("fix-auditor", "MASTER");
  return {
    cookie: `${M7_SESSION_COOKIE}=${token}`,
    ...extra,
  };
}

async function makeStatementWorkbookBuffer(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("거래명세서");
  ws.addRow(["업체명", "품목명", "수량", "단가", "공급가액", "세액", "합계"]);
  ws.addRow(["좋은상자", "인클리어 단상자", 100, 1000, 100000, 10000, 110000]);
  const arr = await wb.xlsx.writeBuffer();
  return Buffer.from(arr);
}

beforeAll(async () => {
  await prisma.companyProfile.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      legalName: "주식회사 웨트러스트",
      ceoName: "대표이사",
      businessRegNo: "111-81-22222",
      businessRegNoDigits: "1118122222",
      currentAddress: "서울특별시 강남구 역삼로 17길 51, 5층",
      previousAddresses: [],
      legacyAddressKeywords: [],
    },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
  await temp.drop();
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "BillingRequestInvoice",
      "BillingRequestEvent",
      "BillingRequest",
      "ClosingEvidence",
      "Allocation",
      "StatementLine",
      "VendorStatement",
      "PurchaseOrderLine",
      "PurchaseOrder",
      "ClosingPeriod",
      "Vendor"
    RESTART IDENTITY CASCADE
  `);
});

describe("이슈 1: 마감 회차/귀속월 미지정 시 2026-11 고정 업로드 방지", () => {
  it("POST /api/statements: yearMonth가 누락되거나 공란이면 2026-11로 올리지 않고 400으로 거부한다", async () => {
    const buf = await makeStatementWorkbookBuffer();

    // 1) yearMonth 필드 누락
    const fdMissing = new FormData();
    fdMissing.append(
      "file",
      new File([new Uint8Array(buf)], "12월_명세서.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })
    );
    const resMissing = await statementsRoute.POST(
      new NextRequest("http://localhost:3001/api/statements", {
        method: "POST",
        headers: authHeaders(),
        body: fdMissing,
      })
    );
    expect(resMissing.status).toBe(400);

    // 2) yearMonth 빈 문자열
    const fdBlank = new FormData();
    fdBlank.append("yearMonth", "   ");
    fdBlank.append(
      "file",
      new File([new Uint8Array(buf)], "12월_명세서.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })
    );
    const resBlank = await statementsRoute.POST(
      new NextRequest("http://localhost:3001/api/statements", {
        method: "POST",
        headers: authHeaders(),
        body: fdBlank,
      })
    );
    expect(resBlank.status).toBe(400);

    // 2026-11로 잘못 적재된 명세서 줄이 0건이어야 한다
    expect(
      await prisma.statementLine.count({ where: { yearMonth: "2026-11" } })
    ).toBe(0);
  });

  it("GET /api/billing-requests/bundle-pdf: yearMonth 누락 시 2026-11로 기본 대입하지 않고 400을 반환한다", async () => {
    const res = await bundlePdfRoute.GET(
      new NextRequest("http://localhost:3001/api/billing-requests/bundle-pdf", {
        headers: authHeaders(),
      })
    );
    expect(res.status).toBe(400);
  });

  it("UI 계약: ClosingWorkbench는 마감 회차가 없을 때 2026-11을 기본 귀속월로 내려보내지 않는다", () => {
    const wbSrc = readFileSync(
      join(process.cwd(), "src/components/ClosingWorkbench.tsx"),
      "utf8"
    );
    expect(wbSrc).not.toContain('detail?.yearMonth ?? "2026-11"');
  });
});

describe("이슈 2: 대조 중(IN_REVIEW) 업체가 남아 있으면 확정증빙묶음 PDF 차단 및 미리보기 누락 표시", () => {
  it("업체 A는 계산서 확인 완료이고 업체 B는 배분 미확정(대조 중, paidLineCount=0)일 때 최종 묶음 PDF는 409로 차단하고, 미리보기 PDF는 미완료 표지(X-Bundle-Preview=true)와 누락 업체 안내를 포함한다", async () => {
    const ym = "2026-12";
    const vendorA = await prisma.vendor.create({
      data: {
        name: "좋은상자",
        businessRegNo: "123-81-11111",
        businessRegNoDigits: "1238111111",
        taxType: "TAXABLE",
      },
    });
    const vendorB = await prisma.vendor.create({
      data: {
        name: "유림산업",
        businessRegNo: "234-81-22222",
        businessRegNoDigits: "2348122222",
        taxType: "TAXABLE",
      },
    });

    // 업체 A: 발주 + 명세서 + 확정 배분(CONFIRMED) + 증빙 + 발행 요청 + 세금계산서 확인 완료
    const poA = await prisma.purchaseOrder.create({
      data: {
        poNumber: "PO-A-202612",
        vendorId: vendorA.id,
        orderDate: "2026-12-01",
        status: "CONFIRMED",
      },
    });
    const poLineA = await prisma.purchaseOrderLine.create({
      data: {
        orderId: poA.id,
        lineCode: "PO-A-202612-1",
        itemName: "단상자 A",
        unit: "EA",
        orderQty: 100,
        unitPrice: 1000,
      },
    });
    const stmtA = await prisma.vendorStatement.create({
      data: { yearMonth: ym, vendorId: vendorA.id, vendorNameRaw: vendorA.name },
    });
    const slA = await prisma.statementLine.create({
      data: {
        statementId: stmtA.id,
        yearMonth: ym,
        vendorId: vendorA.id,
        vendorNameRaw: vendorA.name,
        rawItemName: "단상자 A",
        billedQty: 100,
        billedUnitPrice: 1000,
        billedSupplyAmount: 100_000n,
        billedVatAmount: 10_000n,
        billedTotalAmount: 110_000n,
        paymentType: "PAID",
      },
    });
    await prisma.allocation.create({
      data: {
        yearMonth: ym,
        statementLineId: slA.id,
        poLineId: poLineA.id,
        statementQty: 100,
        poUnitQty: 100,
        billedPoUnitPrice: 1000,
        allocatedSupplyAmount: 100_000n,
        status: "CONFIRMED",
        decidedBy: "fix-auditor",
      },
    });

    // 업체 A 증빙(거래명세서 + 세금계산서) 업로드
    const stmtPdf = buildSimpleTextPdf([["Vendor A Statement"]]);
    const invPdf = buildSimpleTextPdf([["Vendor A Tax Invoice"]]);

    const fdStmt = new FormData();
    fdStmt.append("vendorId", vendorA.id);
    fdStmt.append("yearMonth", ym);
    fdStmt.append("kind", "STATEMENT");
    fdStmt.append("file", new File([new Uint8Array(stmtPdf)], "vendorA-stmt.pdf"));
    const evStmtRes = await evidenceRoute.POST(
      new NextRequest("http://localhost:3001/api/evidence", {
        method: "POST",
        headers: authHeaders(),
        body: fdStmt,
      })
    );
    expect(evStmtRes.status).toBe(201);

    const fdInv = new FormData();
    fdInv.append("vendorId", vendorA.id);
    fdInv.append("yearMonth", ym);
    fdInv.append("kind", "TAX_INVOICE");
    fdInv.append("file", new File([new Uint8Array(invPdf)], "vendorA-inv.pdf"));
    const evInvRes = await evidenceRoute.POST(
      new NextRequest("http://localhost:3001/api/evidence", {
        method: "POST",
        headers: authHeaders(),
        body: fdInv,
      })
    );
    expect(evInvRes.status).toBe(201);
    const invEvId = (await evInvRes.json()).evidence.id as string;

    // 업체 A 발행 요청 + 계산서 확인 완료
    const issueRes = await billingRequestsRoute.POST(
      new NextRequest("http://localhost:3001/api/billing-requests", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ yearMonth: ym, vendorIds: [vendorA.id] }),
      })
    );
    expect(issueRes.status).toBe(201);
    const reqAId = (await issueRes.json()).requests[0].id as string;

    const verifyRes = await verifyInvoiceRoute.POST(
      new NextRequest(
        `http://localhost:3001/api/billing-requests/${reqAId}/verify-invoice`,
        {
          method: "POST",
          headers: authHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            approvalNo: "20261230-VENDORA-0001",
            issueDate: "2026-12-30",
            supplyAmount: 100_000,
            vatAmount: 10_000,
            supplierBizNo: vendorA.businessRegNo,
            evidenceId: invEvId,
          }),
        }
      ),
      { params: Promise.resolve({ id: reqAId }) }
    );
    expect(verifyRes.status).toBe(200);

    // 업체 B: 명세서가 올라왔으나 배분이 PROPOSED(미확정) 상태 → status = IN_REVIEW(대조 중), paidLineCount = 0
    const stmtB = await prisma.vendorStatement.create({
      data: { yearMonth: ym, vendorId: vendorB.id, vendorNameRaw: vendorB.name },
    });
    const slB = await prisma.statementLine.create({
      data: {
        statementId: stmtB.id,
        yearMonth: ym,
        vendorId: vendorB.id,
        vendorNameRaw: vendorB.name,
        rawItemName: "파우치 B",
        billedQty: 500,
        billedUnitPrice: 200,
        billedSupplyAmount: 100_000n,
        billedVatAmount: 10_000n,
        billedTotalAmount: 110_000n,
        paymentType: "PAID",
      },
    });
    await prisma.allocation.create({
      data: {
        yearMonth: ym,
        statementLineId: slB.id,
        poLineId: null,
        statementQty: 500,
        poUnitQty: 500,
        billedPoUnitPrice: 200,
        allocatedSupplyAmount: 100_000n,
        status: "PROPOSED",
      },
    });

    // 1) 최종 확정증빙묶음 PDF 요청(preview=false) → 반드시 409 BUNDLE_INCOMPLETE로 차단!
    const finalRes = await bundlePdfRoute.GET(
      new NextRequest(
        `http://localhost:3001/api/billing-requests/bundle-pdf?yearMonth=${ym}`,
        { headers: authHeaders() }
      )
    );
    expect(finalRes.status).toBe(409);
    const finalJson = await finalRes.json();
    expect(finalJson.code).toBe("BUNDLE_INCOMPLETE");
    expect(finalJson.error).toContain("유림산업");

    // 2) 미리보기 PDF 요청(preview=true) → 미완료 표지(X-Bundle-Preview=true) + '_미완료미리보기.pdf' 파일명!
    const previewRes = await bundlePdfRoute.GET(
      new NextRequest(
        `http://localhost:3001/api/billing-requests/bundle-pdf?yearMonth=${ym}&preview=true`,
        { headers: authHeaders() }
      )
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get("X-Bundle-Preview")).toBe("true");
    const disp = decodeURIComponent(
      previewRes.headers.get("Content-Disposition") ?? ""
    );
    expect(disp).toContain("_미완료미리보기.pdf");
    expect(disp).not.toContain("_확정증빙묶음.pdf");

    const pdfText = Buffer.from(await previewRes.arrayBuffer()).toString("latin1");
    expect(pdfText).toContain("STATUS: PREVIEW ONLY - NOT ALL VENDORS VERIFIED");
  });

  it("UI 계약: BillingRequestPanel은 대조 중(pendingLineCount > 0) 업체가 있으면 최종 증빙 묶음 다운로드 버튼을 숨긴다", () => {
    const panelSrc = readFileSync(
      join(process.cwd(), "src/components/closing/BillingRequestPanel.tsx"),
      "utf8"
    );
    expect(panelSrc).not.toContain(
      'rows.every((r) => r.status === "INVOICE_VERIFIED" || r.paidLineCount === 0)'
    );
  });
});
