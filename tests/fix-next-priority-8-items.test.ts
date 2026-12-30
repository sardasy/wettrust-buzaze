import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import ExcelJS from "exceljs";

const temp = await vi.hoisted(async () => {
  process.env.M7_SESSION_SECRET =
    "test-secret-for-next-priority-8-items-at-least-32-chars";
  process.env.M7_USERS = "qa-next8:test-password-1234:MASTER";
  const { createTempSchema } = await import("./support/temp-schema");
  const t = await createTempSchema("fix_next8");
  if (!t) throw new Error("테스트용 임시 스키마 생성에 실패했습니다.");
  process.env.DATABASE_URL = t.url;
  return t;
});

const { prisma } = await import("@/lib/prisma");
const { createM7SessionToken, M7_SESSION_COOKIE } = await import(
  "@/lib/m7-session"
);
const evidenceRoute = await import("@/app/api/evidence/route");
const evidenceIdRoute = await import("@/app/api/evidence/[id]/route");
const billingRequestsRoute = await import("@/app/api/billing-requests/route");
const vendorsRoute = await import("@/app/api/master/vendors/route");
const traceRoute = await import(
  "@/app/api/m7/production-lines/[id]/trace/route"
);
const { buildSimpleTextPdf } = await import(
  "@/modules/billing-request/pdf-bundle"
);
const { getM7 } = await import("@/modules/m7/planning-app/infra/runtime");

function authHeaders(extra: Record<string, string> = {}) {
  const token = createM7SessionToken("qa-next8", "MASTER");
  return {
    cookie: `${M7_SESSION_COOKIE}=${token}`,
    ...extra,
  };
}

async function makeSimpleBomXlsx(fgCode: string, matCode: string): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("BOM_업로드");
  ws.addRow([
    "완제품 품번",
    "완제품(규격)",
    "기준수량(카톤당 포장)",
    "라인 No.",
    "포장 단계",
    "자재 품번",
    "자재명",
    "사양",
    "규격",
    "소요량(기준수량당)",
    "단위",
    "손실률(%)",
    "적용 시작일",
    "근거 문서/Rev",
    "비고",
    "원본 위치",
  ]);
  ws.addRow([
    fgCode,
    "테스트 완제품",
    100,
    "1",
    "3차 단상자",
    matCode,
    "테스트 단상자",
    "",
    "",
    100,
    "EA",
    0,
    "2026-12-01",
    "DOC-BOM-TEST",
    "",
    "BOM_업로드!A2",
  ]);
  const matSheet = wb.addWorksheet("자재목록");
  matSheet.addRow(["자재 품번", "포장 단계", "자재명", "사양", "규격", "단위"]);
  matSheet.addRow([matCode, "3차 단상자", "테스트 단상자", "", "", "EA"]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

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
      "ClosingPeriod",
      "BomSubComponent",
      "BomLine",
      "BomVersion",
      "BomValidationIssue",
      "BomStagingRow",
      "BomUploadBatch",
      "ApprovalRecord",
      "ProductionCompletion",
      "RequirementLine",
      "RequirementSnapshot",
      "ProductionOrderLine",
      "ProductionOrder",
      "ReleaseDecision",
      "LotEvidence",
      "Lot",
      "Manufacturer",
      "Vendor",
      "Item"
    RESTART IDENTITY CASCADE
  `);
});

describe("그다음 고칠 문제 8건 회귀 검증", () => {
  it("1·2번: 증빙 종류 변경(PATCH) · 삭제(DELETE) 후 동일 파일 재업로드가 가능하고, 무상 품목만 있는 업체는 0원 발행 요청이 차단된다", async () => {
    const ym = "2026-12";
    const vendor = await prisma.vendor.create({
      data: {
        name: "무상전용업체",
        businessRegNo: "333-81-44444",
        businessRegNoDigits: "3338144444",
        taxType: "TAXABLE",
      },
    });

    // 무상 품목만 있는 확정 배분 (0원)
    const stmt = await prisma.vendorStatement.create({
      data: { yearMonth: ym, vendorId: vendor.id, vendorNameRaw: vendor.name },
    });
    const sl = await prisma.statementLine.create({
      data: {
        statementId: stmt.id,
        yearMonth: ym,
        vendorId: vendor.id,
        vendorNameRaw: vendor.name,
        rawItemName: "무상 동봉 스티커",
        billedQty: 100,
        billedUnitPrice: 0,
        billedSupplyAmount: 0n,
        billedVatAmount: 0n,
        billedTotalAmount: 0n,
        paymentType: "FREE",
      },
    });
    await prisma.allocation.create({
      data: {
        yearMonth: ym,
        statementLineId: sl.id,
        statementQty: 100,
        poUnitQty: 100,
        billedPoUnitPrice: 0,
        allocatedSupplyAmount: 0n,
        status: "CONFIRMED",
        decidedBy: "qa-next8",
      },
    });

    // 1) 증빙을 잘못된 종류(OTHER)로 업로드 → PATCH로 STATEMENT 변경 → DELETE 후 동일 파일 재업로드 성공
    const pdfBytes = buildSimpleTextPdf([["Evidence Reupload Test"]]);
    const uploadOnce = async (kind: string) => {
      const fd = new FormData();
      fd.append("vendorId", vendor.id);
      fd.append("yearMonth", ym);
      fd.append("kind", kind);
      fd.append("file", new File([new Uint8Array(pdfBytes)], "ev.pdf"));
      return evidenceRoute.POST(
        new NextRequest("http://localhost:3001/api/evidence", {
          method: "POST",
          headers: authHeaders(),
          body: fd,
        })
      );
    };

    const up1 = await uploadOnce("OTHER");
    expect(up1.status).toBe(201);
    const evId = (await up1.json()).evidence.id as string;

    const patchRes = await evidenceIdRoute.PATCH(
      new NextRequest(`http://localhost:3001/api/evidence/${evId}`, {
        method: "PATCH",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ kind: "STATEMENT" }),
      }),
      { params: Promise.resolve({ id: evId }) }
    );
    expect(patchRes.status).toBe(200);
    expect((await patchRes.json()).evidence.kind).toBe("STATEMENT");

    const delRes = await evidenceIdRoute.DELETE(
      new NextRequest(`http://localhost:3001/api/evidence/${evId}`, {
        method: "DELETE",
        headers: authHeaders(),
      }),
      { params: Promise.resolve({ id: evId }) }
    );
    expect(delRes.status).toBe(200);

    const up2 = await uploadOnce("STATEMENT");
    expect(up2.status).toBe(201);

    // 2) 무상 품목만 있는 업체에 발행 요청 시도 → 409 NO_BILLABLE_LINES 차단 (0원 요청 금지!)
    const reqRes = await billingRequestsRoute.POST(
      new NextRequest("http://localhost:3001/api/billing-requests", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ yearMonth: ym, vendorIds: [vendor.id] }),
      })
    );
    expect(reqRes.status).toBe(409);
    const reqJson = await reqRes.json();
    expect(reqJson.code).toBe("NO_BILLABLE_LINES");
  });

  it("4번: 누락 품목 때문에 REJECTED된 BOM 파일을 누락 품목 등록 후 다시 올리면 예전 거절 결과가 아니라 정상 VALIDATED로 반영된다", async () => {
    const bomBytes = await makeSimpleBomXlsx("FG-REUP-01", "MAT-REUP-01");
    const m7 = getM7();

    // 1차 업로드: 품목 미등록 → REJECTED
    const first = await m7.bom.upload({
      file: bomBytes,
      fileName: "bom-reup.xlsx",
      uploadedBy: "qa-next8",
      immediately: true,
    });
    expect(first.status).toBe("REJECTED");

    // 품목 등록 없이 그대로 재업로드 → 여전히 REJECTED (중복 배치 미생성)
    const stillBad = await m7.bom.upload({
      file: bomBytes,
      fileName: "bom-reup.xlsx",
      uploadedBy: "qa-next8",
      immediately: true,
    });
    expect(stillBad.status).toBe("REJECTED");
    expect(stillBad.reused).toBe(true);

    // 누락 품목 2종 등록
    await prisma.item.createMany({
      data: [
        { ecountCode: "FG-REUP-01", name: "테스트 완제품", kind: "FINISHED", unit: "EA" },
        { ecountCode: "MAT-REUP-01", name: "테스트 단상자", kind: "MATERIAL", unit: "EA" },
      ],
    });

    // 2차 업로드: 같은 파일 그대로 재업로드 → 정상 VALIDATED!
    const second = await m7.bom.upload({
      file: bomBytes,
      fileName: "bom-reup.xlsx",
      uploadedBy: "qa-next8",
      immediately: true,
    });
    expect(second.status).toBe("VALIDATED");
    expect(second.reused).toBe(false);
    expect(second.appliedVersionIds).toHaveLength(1);
  });

  it("7·8번: 이력 추적에 로그인 계정 대신 실제 판정자명(decidedByName)이 표시되고, 협력업체 등록·수정 API가 billingBasis를 저장한다", async () => {
    // 8번: 협력업체 등록 시 billingBasis 저장 & 수정
    const createRes = await vendorsRoute.POST(
      new NextRequest("http://localhost:3001/api/master/vendors", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          name: "청구기준업체",
          businessRegNo: "555-81-66666",
          taxType: "TAXABLE",
          billingBasis: "USAGE",
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdVendor = (await createRes.json()).vendor;
    expect(createdVendor.billingBasis).toBe("USAGE");

    // 7번: 이력 추적에서 decidedByName("홍길동 품질팀장") 우선 표시
    const mfr = await prisma.manufacturer.create({
      data: { code: "NN", name: "뉴앤뉴", kind: "CONTRACT", ecountWarehouseCode: "W-NN" },
    });
    const po = await prisma.productionOrder.create({
      data: {
        orderNo: "PO-DECIDER-1",
        manufacturerId: mfr.id,
        orderedOn: new Date("2026-12-01T00:00:00.000Z"),
        createdBy: "qa-next8",
      },
    });
    const line = await prisma.productionOrderLine.create({
      data: {
        orderId: po.id,
        lineNo: 1,
        finishedItemId: "FG-DEC-1",
        orderQty: 100,
        completedQty: 100,
        dueDate: new Date("2026-12-30T00:00:00.000Z"),
        status: "DRAFT",
      },
    });
    const lot = await prisma.lot.create({
      data: {
        manufacturerCode: "NN",
        itemCode: "FG-DEC-1",
        rawLotNo: "LOT-DEC-1",
        normalizedLotNo: "LOTDEC1",
        createdBy: "qa-next8",
      },
    });
    await prisma.productionCompletion.create({
      data: {
        poLineId: line.id,
        seq: 1,
        qty: 100,
        cumulativeQty: 100,
        completedOn: new Date("2026-12-10T00:00:00.000Z"),
        lotNo: lot.rawLotNo,
        lotId: lot.id,
        sourceKey: "COMP-DEC-1",
        enteredBy: "qa-next8",
      },
    });
    await prisma.releaseDecision.create({
      data: {
        lotId: lot.id,
        decision: "PASS",
        reason: "적합",
        decidedBy: "master-demo",
        decidedByName: "홍길동 품질팀장",
        evidenceCount: 1,
      },
    });

    const traceRes = await traceRoute.GET(
      new Request(`http://localhost:3001/api/m7/production-lines/${line.id}/trace`, {
        headers: authHeaders(),
      }),
      { params: Promise.resolve({ id: line.id }) }
    );
    expect(traceRes.status).toBe(200);
    const traceJson = await traceRes.json();
    expect(
      traceJson.productionLotsAndShipments.completions[0].lot.releaseDecisions[0].decidedBy
    ).toBe("홍길동 품질팀장");
  });

  it("3·5·6·8번 UI 계약: 2월 말일 계산, 월말 재고 차이 알림 동기화, 출하 업로드 후 집계 재조회, 협력업체 청구기준 입력 존재", () => {
    const billingPanel = readFileSync(
      join(process.cwd(), "src/components/closing/BillingRequestPanel.tsx"),
      "utf8"
    );
    expect(billingPanel).toContain("lastDayOfYearMonth");
    expect(billingPanel).not.toContain("`${yearMonth}-30`");

    const reconRoute = readFileSync(
      join(process.cwd(), "src/app/api/m7/stock/monthly-recon/route.ts"),
      "utf8"
    );
    expect(reconRoute).toContain('kind: "MONTHLY_RETURN_DIFF"');

    const logisticsViews = readFileSync(
      join(process.cwd(), "src/components/logistics/DirectLogisticsViews.tsx"),
      "utf8"
    );
    expect(logisticsViews).toContain("refreshKey={summaryRefreshKey}");

    const wb = readFileSync(
      join(process.cwd(), "src/components/ClosingWorkbench.tsx"),
      "utf8"
    );
    expect(wb).toContain("청구기준");
    expect(wb).toContain("stockDiffRefreshKey");
  });
});
