import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";

const temp = await vi.hoisted(async () => {
  const { createTempSchema } = await import("./support/temp-schema");
  return createTempSchema("q04_billing_s2_s5");
});

const tmpEvidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), "wettrust-evidence-q04-"));
process.env.EVIDENCE_STORAGE_DIR = tmpEvidenceDir;

const { prisma } = await import("@/lib/prisma");
const { buildSimpleTextPdf } = await import("@/modules/billing-request");
const { validateEvidenceBytes } = await import("@/modules/evidence");
const closingMod = await import("@/modules/closing");
const evidenceRoute = await import("@/app/api/evidence/route");
const billingRequestsRoute = await import("@/app/api/billing-requests/route");
const verifyInvoiceRoute = await import("@/app/api/billing-requests/[id]/verify-invoice/route");
const bundlePdfRoute = await import("@/app/api/billing-requests/bundle-pdf/route");

function makeSessionHeaders(extra: Record<string, string> = {}): Record<string, string> {
  process.env.M7_USERS = "billing-tester:test-password-1234:MASTER";
  process.env.M7_SESSION_SECRET =
    process.env.M7_SESSION_SECRET || "test-q04-billing-secret-key-0123456789";
  const token = createM7SessionToken("billing-tester", "MASTER");
  return {
    cookie: `${M7_SESSION_COOKIE}=${token}`,
    ...extra,
  };
}

// Minimal valid 1x1 PNG & 1x1 JPEG bytes
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082",
  "hex"
);
const TINY_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x03, 0x01,
  0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
]);

describe("Q04 조각 2 & 5장 #11: 증빙 내용 검증 및 모듈 경계 규칙", () => {
  it("확장자가 .pdf여도 ZIP/XLSX·암호화 PDF·손상 PDF는 거부하고 유효한 PDF·PNG·JPG만 허용한다", () => {
    const valid2PagePdf = buildSimpleTextPdf([["Page 1"], ["Page 2"]]);
    expect(validateEvidenceBytes(valid2PagePdf)).toEqual({
      mimeType: "application/pdf",
      pageCount: 2,
    });
    expect(validateEvidenceBytes(TINY_PNG)).toEqual({
      mimeType: "image/png",
      pageCount: 1,
    });
    expect(validateEvidenceBytes(TINY_JPEG)).toEqual({
      mimeType: "image/jpeg",
      pageCount: 1,
    });

    // ZIP header disguised as .pdf
    const fakeZipAsPdf = Buffer.from("PK\x03\x04fake-excel-content", "latin1");
    expect(() => validateEvidenceBytes(fakeZipAsPdf)).toThrow(/PDF, PNG, JPG/);

    // Encrypted PDF
    const encryptedPdf = Buffer.from(
      "%PDF-1.4\n1 0 obj << /Type /Page >> endobj\ntrailer << /Encrypt 9 0 R >>\n%%EOF",
      "latin1"
    );
    expect(() => validateEvidenceBytes(encryptedPdf)).toThrow(/암호/);

    // Corrupt PDF (missing %%EOF)
    const corruptPdf = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n", "latin1");
    expect(() => validateEvidenceBytes(corruptPdf)).toThrow(/손상/);
  });

  it("5장 #11: dependency-cruiser 설정이 procurement/statement/allocation → billing-request 및 evidence → 업무모듈 참조를 금지한다", async () => {
    // Load .dependency-cruiser.cjs rules and verify forbidden regexes actively match illegal edges
    const { createRequire } = await import("node:module");
    const req = createRequire(import.meta.url);
    const depConfig = req("../.dependency-cruiser.cjs") as {
      forbidden: Array<{
        name: string;
        from: { path?: string };
        to: { path?: string };
      }>;
    };

    const upstreamRule = depConfig.forbidden.find(
      (r) => r.name === "no-upstream-to-billing-request"
    );
    expect(upstreamRule).toBeDefined();
    expect(new RegExp(upstreamRule!.from.path!).test("src/modules/allocation/service.ts")).toBe(
      true
    );
    expect(new RegExp(upstreamRule!.to.path!).test("src/modules/billing-request/index.ts")).toBe(
      true
    );

    const evidenceRule = depConfig.forbidden.find(
      (r) => r.name === "evidence-no-business-modules"
    );
    expect(evidenceRule).toBeDefined();
    expect(new RegExp(evidenceRule!.from.path!).test("src/modules/evidence/service.ts")).toBe(
      true
    );
    expect(new RegExp(evidenceRule!.to.path!).test("src/modules/closing/index.ts")).toBe(true);
    expect(new RegExp(evidenceRule!.to.path!).test("src/modules/evidence/validator.ts")).toBe(
      false
    );
  });
});

describe.skipIf(!temp)("Q04 (GAP-03) 조각 2~5: 증빙 보관 → 발행 요청 → 요청 후 1원 변경 확정 차단 → 계산서/수정계산서 확인 → 묶음 PDF → 마감 잠금", () => {
  let vendorAId = "";
  let vendorBId = "";

  beforeAll(async () => {
    await prisma.companyProfile.create({
      data: {
        code: "DEFAULT",
        legalName: "(주)웨트러스트",
        businessRegNo: "129-86-12345",
        businessRegNoDigits: "1298612345",
        ceoName: "방지환",
        currentAddress: "경기도 성남시 분당구 판교로25번길 6-6, 1층",
        previousAddresses: ["경기도 성남시 분당구 정자일로 27"],
        legacyAddressKeywords: ["정자일로"],
        receiverEmail: "tax@wettrust.co.kr",
      },
    });

    const va = await prisma.vendor.create({
      data: {
        code: "V-DW",
        name: "두원메디텍",
        businessRegNo: "403-81-21843",
        businessRegNoDigits: "4038121843",
        taxType: "TAXABLE",
        billingBasis: "PASS_THROUGH",
      },
    });
    const vb = await prisma.vendor.create({
      data: {
        code: "V-YL",
        name: "유림산업",
        businessRegNo: "125-18-28146",
        businessRegNoDigits: "1251828146",
        taxType: "TAXABLE",
        billingBasis: "DELIVERY",
      },
    });
    vendorAId = va.id;
    vendorBId = vb.id;
  });

  afterAll(async () => {
    await temp?.drop();
    try {
      fs.rmSync(tmpEvidenceDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  });

  async function uploadEvidenceViaApi(params: {
    vendorId: string;
    yearMonth: string;
    kind: string;
    fileName: string;
    bytes: Buffer;
  }) {
    const fd = new FormData();
    fd.append("vendorId", params.vendorId);
    fd.append("yearMonth", params.yearMonth);
    fd.append("kind", params.kind);
    fd.append("file", new File([new Uint8Array(params.bytes)], params.fileName));
    return evidenceRoute.POST(
      new NextRequest("http://localhost:3001/api/evidence", {
        method: "POST",
        headers: makeSessionHeaders(),
        body: fd,
      })
    );
  }

  it("전체 생애주기: 미확정 줄/증빙 누락 차단 → 일괄 요청 → 요청 후 1원 변경 시 기존 회차 확정 차단 → 2차 재요청 → 수정계산서 순액 확인 → 묶음 PDF 쪽수·순서 일치 → CLOSED 잠금", async () => {
    const ym = "2026-11";

    // 1) 두원메디텍(756,000원) & 유림산업(1,000,000원) 명세서 및 배분 생성 (처음엔 두원메디텍 PROPOSED 상태)
    const stmtA = await prisma.vendorStatement.create({
      data: {
        yearMonth: ym,
        vendorId: vendorAId,
        vendorNameRaw: "두원메디텍",
        lines: {
          create: [
            {
              yearMonth: ym,
              vendorId: vendorAId,
              vendorNameRaw: "두원메디텍",
              rawItemName: "멸균 위탁 처리비",
              unit: "식",
              billedQty: 1,
              billedUnitPrice: 756_000,
              billedSupplyAmount: 756_000n,
              billedVatAmount: 75_600n,
              billedTotalAmount: 831_600n,
            },
          ],
        },
      },
      include: { lines: true },
    });
    const allocA = await prisma.allocation.create({
      data: {
        yearMonth: ym,
        statementLineId: stmtA.lines[0].id,
        statementQty: 1,
        poUnitQty: 1,
        billedPoUnitPrice: 756_000,
        allocatedSupplyAmount: 756_000n,
        status: "PROPOSED",
        reasons: ["BASIS_AMOUNT_CHECK"],
      },
    });

    const stmtB = await prisma.vendorStatement.create({
      data: {
        yearMonth: ym,
        vendorId: vendorBId,
        vendorNameRaw: "유림산업",
        lines: {
          create: [
            {
              yearMonth: ym,
              vendorId: vendorBId,
              vendorNameRaw: "유림산업",
              rawItemName: "단상자",
              unit: "ea",
              billedQty: 1000,
              billedUnitPrice: 1000,
              billedSupplyAmount: 1_000_000n,
              billedVatAmount: 100_000n,
              billedTotalAmount: 1_100_000n,
            },
          ],
        },
      },
      include: { lines: true },
    });
    await prisma.allocation.create({
      data: {
        yearMonth: ym,
        statementLineId: stmtB.lines[0].id,
        statementQty: 1000,
        poUnitQty: 1000,
        billedPoUnitPrice: 1000,
        allocatedSupplyAmount: 1_000_000n,
        status: "AUTO",
        reasons: ["QTY_PRICE_UNIQUE"],
      },
    });

    // 2) 확인 필요 줄이 남은 두원메디텍에 직접 API로 발행 요청 시 409 UNCONFIRMED_LINES_REMAIN 차단 (4장 불변 #2)
    const blockedUnconfirmed = await billingRequestsRoute.POST(
      new NextRequest("http://localhost:3001/api/billing-requests", {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ yearMonth: ym, vendorIds: [vendorAId] }),
      })
    );
    expect(blockedUnconfirmed.status).toBe(409);
    expect((await blockedUnconfirmed.json()).code).toBe("UNCONFIRMED_LINES_REMAIN");

    // 3) 유림산업은 배분 AUTO이지만 증빙이 0개이므로 409 EVIDENCE_REQUIRED 차단
    const blockedNoEvidence = await billingRequestsRoute.POST(
      new NextRequest("http://localhost:3001/api/billing-requests", {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ yearMonth: ym, vendorIds: [vendorBId] }),
      })
    );
    expect(blockedNoEvidence.status).toBe(409);
    expect((await blockedNoEvidence.json()).code).toBe("EVIDENCE_REQUIRED");

    // 4) 두원메디텍 배분 확정 + 두 업체 근거 증빙 PDF 업로드 (두원 2쪽, 유림 3쪽) + 동일 파일 중복 업로드 409 확인
    await prisma.allocation.update({
      where: { id: allocA.id },
      data: { status: "CONFIRMED", decidedBy: "billing-tester", decidedAt: new Date() },
    });

    const evBytesA = buildSimpleTextPdf([
      ["Doowon Supporting Page 1"],
      ["Doowon Supporting Page 2"],
    ]);
    const evResA1 = await uploadEvidenceViaApi({
      vendorId: vendorAId,
      yearMonth: ym,
      kind: "SUB_EVIDENCE",
      fileName: "doowon_sub.pdf",
      bytes: evBytesA,
    });
    expect(evResA1.status).toBe(201);

    // 같은 해시 파일 중복 저장 금지 -> 409 DUPLICATE_EVIDENCE
    const evResADup = await uploadEvidenceViaApi({
      vendorId: vendorAId,
      yearMonth: ym,
      kind: "SUB_EVIDENCE",
      fileName: "doowon_sub_copy.pdf",
      bytes: evBytesA,
    });
    expect(evResADup.status).toBe(409);
    expect((await evResADup.json()).code).toBe("DUPLICATE_EVIDENCE");

    const evBytesB = buildSimpleTextPdf([
      ["Yurim Statement Page 1"],
      ["Yurim Statement Page 2"],
      ["Yurim Statement Page 3"],
    ]);
    const evResB1 = await uploadEvidenceViaApi({
      vendorId: vendorBId,
      yearMonth: ym,
      kind: "STATEMENT",
      fileName: "yurim_stmt.pdf",
      bytes: evBytesB,
    });
    expect(evResB1.status).toBe(201);

    // 5) 요청 가능 업체 일괄 요청 (allReady: true) -> 2개 업체 모두 1차 요청 생성
    const bulkIssueRes = await billingRequestsRoute.POST(
      new NextRequest("http://localhost:3001/api/billing-requests", {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ yearMonth: ym, allReady: true }),
      })
    );
    expect(bulkIssueRes.status).toBe(201);
    const issuedList = (await bulkIssueRes.json()).requests as Array<{
      id: string;
      vendorId: string;
      roundNo: number;
      supplyAmount: number;
      vatAmount: number;
      requestMessage: string;
    }>;
    expect(issuedList).toHaveLength(2);
    const reqA1 = issuedList.find((r) => r.vendorId === vendorAId)!;
    const reqB1 = issuedList.find((r) => r.vendorId === vendorBId)!;
    expect(reqA1.roundNo).toBe(1);
    expect(reqA1.requestMessage).toContain("756,000원");
    expect(reqA1.requestMessage).toContain("판교로25번길 6-6");
    expect(reqA1.requestMessage).toContain("tax@wettrust.co.kr");

    // 6) 마감 회차 생성 및 대사 완료(RECONCILED) 상태에서, 요청 이후 금액 1원 변경 시 기존 회차 확정 금지 검증 (QA.md Q04 핵심 종료 조건!)
    const period = await closingMod.createOrGetClosingPeriod(ym);
    await prisma.internalPurchaseLine.createMany({
      data: [
        {
          periodId: period.id,
          vendorId: vendorAId,
          vendorNameRaw: "두원메디텍",
          businessRegNoRaw: "403-81-21843",
          itemName: "멸균 위탁 처리비",
          quantity: 1,
          unitPrice: 756000,
          supplyAmount: 756_000n,
          vatAmount: 75_600n,
          totalAmount: 831_600n,
        },
        {
          periodId: period.id,
          vendorId: vendorBId,
          vendorNameRaw: "유림산업",
          businessRegNoRaw: "125-18-28146",
          itemName: "단상자",
          quantity: 1000,
          unitPrice: 1000,
          supplyAmount: 1_000_000n,
          vatAmount: 100_000n,
          totalAmount: 1_100_000n,
        },
      ],
    });
    await prisma.hometaxInvoice.createMany({
      data: [
        {
          periodId: period.id,
          vendorId: vendorAId,
          approvalNo: "20261110-DW-0001",
          officialApprovalNo: "20261110-DW-0001",
          issueDate: "2026-11-10",
          supplierBizNo: "403-81-21843",
          supplierName: "두원메디텍",
          supplyAmount: 756_000n,
          vatAmount: 75_600n,
          totalAmount: 831_600n,
        },
        {
          periodId: period.id,
          vendorId: vendorBId,
          approvalNo: "20261130-YL-0001",
          officialApprovalNo: "20261130-YL-0001",
          issueDate: "2026-11-30",
          supplierBizNo: "125-18-28146",
          supplierName: "유림산업",
          supplyAmount: 1_000_000n,
          vatAmount: 100_000n,
          totalAmount: 1_100_000n,
        },
      ],
    });

    await closingMod.runPeriodReconciliation(period.id);

    // 두원메디텍 배분 공급가액을 +1원 변경 (756,000 -> 756,001)
    await prisma.allocation.update({
      where: { id: allocA.id },
      data: { allocatedSupplyAmount: 756_001n },
    });
    await prisma.statementLine.update({
      where: { id: stmtA.lines[0].id },
      data: { billedSupplyAmount: 756_001n, billedTotalAmount: 831_601n },
    });

    // (a) 재대사 없이 기존 RECONCILED 회차로 바로 확정 시도해도 즉시 차단됨!
    await expect(closingMod.confirmClosingPeriod(period.id, "billing-tester")).rejects.toThrow(
      /발행 요청 이후/
    );

    // (b) 1차 요청에 계산서 확인 시도해도 409 REQUEST_CHANGED_AFTER_ISSUE 차단!
    const taxEvA = await (
      await uploadEvidenceViaApi({
        vendorId: vendorAId,
        yearMonth: ym,
        kind: "TAX_INVOICE",
        fileName: "doowon_tax.pdf",
        bytes: buildSimpleTextPdf([["Doowon Tax Invoice Page 1"]]),
      })
    ).json();
    const blockedVerifyAfterDrift = await verifyInvoiceRoute.POST(
      new NextRequest(`http://localhost:3001/api/billing-requests/${reqA1.id}/verify-invoice`, {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          approvalNo: "20261110-DW-0001",
          issueDate: "2026-11-10",
          supplyAmount: 756_000,
          vatAmount: 75_600,
          supplierBizNo: "403-81-21843",
          evidenceId: taxEvA.evidence.id,
        }),
      }),
      { params: Promise.resolve({ id: reqA1.id }) }
    );
    expect(blockedVerifyAfterDrift.status).toBe(409);
    expect((await blockedVerifyAfterDrift.json()).code).toBe("REQUEST_CHANGED_AFTER_ISSUE");

    // 7) 원래 금액(756,000원)으로 정정 후 2차 재요청 -> roundNo=2 생성 및 1차 원본 보존
    await prisma.allocation.update({
      where: { id: allocA.id },
      data: { allocatedSupplyAmount: 756_000n },
    });
    await prisma.statementLine.update({
      where: { id: stmtA.lines[0].id },
      data: { billedSupplyAmount: 756_000n, billedTotalAmount: 831_600n },
    });

    const reissueRes = await billingRequestsRoute.POST(
      new NextRequest("http://localhost:3001/api/billing-requests", {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ yearMonth: ym, vendorIds: [vendorAId], reason: "금액 재확인 후 2차 요청" }),
      })
    );
    expect(reissueRes.status).toBe(201);
    const reqA2 = (await reissueRes.json()).requests[0];
    expect(reqA2.roundNo).toBe(2);

    // 8) 두원메디텍 계산서 확인: 1원 차이 거부 후 정상(2026-11-10 작성일 + 구 사업장 주소 안내) 통과
    const oneWonDiffRes = await verifyInvoiceRoute.POST(
      new NextRequest(`http://localhost:3001/api/billing-requests/${reqA2.id}/verify-invoice`, {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          approvalNo: "20261110-DW-0001",
          issueDate: "2026-11-10",
          supplyAmount: 756_001,
          vatAmount: 75_600,
          supplierBizNo: "403-81-21843",
          evidenceId: taxEvA.evidence.id,
        }),
      }),
      { params: Promise.resolve({ id: reqA2.id }) }
    );
    expect(oneWonDiffRes.status).toBe(409);
    expect((await oneWonDiffRes.json()).code).toBe("INVOICE_AMOUNT_MISMATCH");

    const okVerifyA = await verifyInvoiceRoute.POST(
      new NextRequest(`http://localhost:3001/api/billing-requests/${reqA2.id}/verify-invoice`, {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          approvalNo: "20261110-DW-0001",
          issueDate: "2026-11-10",
          supplyAmount: 756_000,
          vatAmount: 75_600,
          supplierBizNo: "403-81-21843",
          buyerAddress: "경기도 성남시 분당구 정자일로 27",
          evidenceId: taxEvA.evidence.id,
        }),
      }),
      { params: Promise.resolve({ id: reqA2.id }) }
    );
    expect(okVerifyA.status).toBe(200);
    const verifiedAData = (await okVerifyA.json()).request;
    expect(verifiedAData.status).toBe("INVOICE_VERIFIED");
    expect(JSON.stringify(verifiedAData.invoices[0].warningsJson)).toContain("LEGACY_BUYER_ADDRESS");

    // 9) 아직 유림산업이 미확인 상태에서 최종 묶음 PDF는 409 차단, 미리보기(preview=true)는 표지(+1쪽) 포함 성공
    const blockedFinalBundle = await bundlePdfRoute.GET(
      new NextRequest(`http://localhost:3001/api/billing-requests/bundle-pdf?yearMonth=${ym}`, {
        method: "GET",
        headers: makeSessionHeaders(),
      })
    );
    expect(blockedFinalBundle.status).toBe(409);

    const previewBundleRes = await bundlePdfRoute.GET(
      new NextRequest(
        `http://localhost:3001/api/billing-requests/bundle-pdf?yearMonth=${ym}&preview=true`,
        { method: "GET", headers: makeSessionHeaders() }
      )
    );
    expect(previewBundleRes.status).toBe(200);
    expect(previewBundleRes.headers.get("X-Bundle-Preview")).toBe("true");
    const previewBytes = Buffer.from(await previewBundleRes.arrayBuffer());
    expect(previewBytes.toString("latin1")).toContain(
      "STATUS: PREVIEW ONLY - NOT ALL VENDORS VERIFIED"
    );

    // 10) 유림산업: 원본(1,100,000) + 수정세금계산서(-100,000, 원승인번호 연결) 순액 1,000,000원 확인
    const taxEvB = await (
      await uploadEvidenceViaApi({
        vendorId: vendorBId,
        yearMonth: ym,
        kind: "TAX_INVOICE",
        fileName: "yurim_tax_amended.pdf",
        bytes: buildSimpleTextPdf([["Yurim Tax Invoice Original + Amended (1 page)"]]),
      })
    ).json();

    const okVerifyB = await verifyInvoiceRoute.POST(
      new NextRequest(`http://localhost:3001/api/billing-requests/${reqB1.id}/verify-invoice`, {
        method: "POST",
        headers: makeSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          invoices: [
            {
              approvalNo: "20261125-YL-ORIG",
              issueDate: "2026-11-25",
              supplyAmount: 1_100_000,
              vatAmount: 110_000,
              supplierBizNo: "125-18-28146",
              evidenceId: taxEvB.evidence.id,
            },
            {
              approvalNo: "20261130-YL-AMEND",
              originalApprovalNo: "20261125-YL-ORIG",
              issueDate: "2026-11-30",
              supplyAmount: -100_000,
              vatAmount: -10_000,
              supplierBizNo: "125-18-28146",
              evidenceId: taxEvB.evidence.id,
            },
          ],
        }),
      }),
      { params: Promise.resolve({ id: reqB1.id }) }
    );
    expect(okVerifyB.status).toBe(200);

    // 11) 모든 업체 확인 완료 후 최종 묶음 PDF: 쪽수 = 두원(2+1) + 유림(3+1) = 정확히 7쪽, 순서 일치! (5장 #10)
    const finalBundleRes = await bundlePdfRoute.GET(
      new NextRequest(`http://localhost:3001/api/billing-requests/bundle-pdf?yearMonth=${ym}`, {
        method: "GET",
        headers: makeSessionHeaders(),
      })
    );
    expect(finalBundleRes.status).toBe(200);
    expect(finalBundleRes.headers.get("X-Bundle-Preview")).toBe("false");
    expect(finalBundleRes.headers.get("X-Bundle-Page-Count")).toBe("7");

    const finalPdfBytes = Buffer.from(await finalBundleRes.arrayBuffer());
    expect(validateEvidenceBytes(finalPdfBytes)).toEqual({
      mimeType: "application/pdf",
      pageCount: 7,
    });
    const finalLatin = finalPdfBytes.toString("latin1");
    const idxAEv = finalLatin.indexOf("Doowon Supporting Page 1");
    const idxATax = finalLatin.indexOf("Doowon Tax Invoice Page 1");
    const idxBEv = finalLatin.indexOf("Yurim Statement Page 1");
    const idxBTax = finalLatin.indexOf("Yurim Tax Invoice Original + Amended");
    expect(idxAEv).toBeGreaterThan(0);
    expect(idxATax).toBeGreaterThan(idxAEv);
    expect(idxBEv).toBeGreaterThan(idxATax);
    expect(idxBTax).toBeGreaterThan(idxBEv);

    // 12) 홈택스 승인번호 일치 후 재대사 및 마감 확정(CLOSED) -> 이후 증빙/요청 모두 409 PERIOD_LOCKED 차단
    await prisma.hometaxInvoice.deleteMany({ where: { periodId: period.id, vendorId: vendorBId } });
    await prisma.hometaxInvoice.createMany({
      data: [
        {
          periodId: period.id,
          vendorId: vendorBId,
          approvalNo: "20261125-YL-ORIG",
          officialApprovalNo: "20261125-YL-ORIG",
          issueDate: "2026-11-25",
          supplierBizNo: "125-18-28146",
          supplierName: "유림산업",
          supplyAmount: 1_100_000n,
          vatAmount: 110_000n,
          totalAmount: 1_210_000n,
        },
        {
          periodId: period.id,
          vendorId: vendorBId,
          approvalNo: "20261130-YL-AMEND",
          officialApprovalNo: "20261130-YL-AMEND",
          issueDate: "2026-11-30",
          supplierBizNo: "125-18-28146",
          supplierName: "유림산업",
          supplyAmount: -100_000n,
          vatAmount: -10_000n,
          totalAmount: -110_000n,
        },
      ],
    });
    const reconSummary = await closingMod.runPeriodReconciliation(period.id);
    expect(reconSummary.exceptionVendorCount).toBe(0);

    const closed = await closingMod.confirmClosingPeriod(period.id, "billing-tester");
    expect(closed.period.status).toBe("CLOSED");

    const lockedEvRes = await uploadEvidenceViaApi({
      vendorId: vendorAId,
      yearMonth: ym,
      kind: "OTHER",
      fileName: "extra_after_close.pdf",
      bytes: buildSimpleTextPdf([["Locked"]]),
    });
    expect(lockedEvRes.status).toBe(409);
    expect((await lockedEvRes.json()).code).toBe("PERIOD_LOCKED");
  });
});
