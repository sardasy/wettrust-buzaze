import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ExcelJS from "exceljs";
import type { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const baseUrl = process.env.M7_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const schema = `scm_audit_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

async function makeHometaxDupXlsxFile(ym: string, dupApprovalNo: string) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("매입세금계산서");
  ws.addRow([
    "작성일자",
    "승인번호",
    "공급자사업자등록번호",
    "상호",
    "품목명",
    "공급가액",
    "세액",
    "합계금액",
  ]);
  ws.addRow([`${ym}-15`, dupApprovalNo, "920-81-10002", "마감잠금업체", "단상자", 100000, 10000, 110000]);
  ws.addRow([`${ym}-15`, dupApprovalNo, "920-81-10002", "마감잠금업체", "단상자", 100000, 10000, 110000]);
  return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

async function makeStatementXlsxFile(fileName: string) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("거래명세서");
  ws.addRow(["업체명", "품명", "규격", "수량", "단가", "공급가액", "부가세", "합계"]);
  ws.addRow(["마감잠금업체", "단상자", "EA", 50, 1000, 50000, 5000, 55000]);
  const buf = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
  return new File([buf], fileName, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

describe.skipIf(!baseUrl)("02·04·06단계 임시 스키마 PostgreSQL 통합 검증 (T05 · T10 · T14/T19 · T18)", () => {
  let db: PrismaClient;
  let admin: pg.Client;
  let diaMfrId: string;
  let cookie: string;

  let allocationMod: typeof import("@/modules/allocation");
  let closingMod: typeof import("@/modules/closing");
  let transfersRoute: typeof import("@/app/api/m7/transfers/route");
  let completionsRoute: typeof import("@/app/api/m7/production-lines/[id]/completions/route");
  let statementsRoute: typeof import("@/app/api/statements/route");

  const authed = (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("cookie", cookie);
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
    vi.stubEnv("M7_USERS", "master-audit:audit-secret:MASTER");

    const [prismaMod, sessionMod] = await Promise.all([
      import("@/lib/prisma"),
      import("@/lib/m7-session"),
    ]);
    db = prismaMod.prisma;
    cookie = `${sessionMod.M7_SESSION_COOKIE}=${sessionMod.createM7SessionToken("master-audit", "MASTER")}`;

    [allocationMod, closingMod, transfersRoute, completionsRoute, statementsRoute] = await Promise.all([
      import("@/modules/allocation"),
      import("@/modules/closing"),
      import("@/app/api/m7/transfers/route"),
      import("@/app/api/m7/production-lines/[id]/completions/route"),
      import("@/app/api/statements/route"),
    ]);

    const dia = await db.manufacturer.create({
      data: { code: "DIA", name: "다이아제약", kind: "CONTRACT", ecountWarehouseCode: "W-DIA", active: true },
    });
    diaMfrId = dia.id;
    await db.manufacturer.create({
      data: { code: "SEJONG", name: "세종 창고", kind: "OWN_PLANT", ecountWarehouseCode: "W-SJ", active: true },
    });
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (db) await db.$disconnect();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    }
  });

  it("04-04 (T05 + 항목1): 동시 배분 시 사유 없는 초과는 409 차단, 사유 있는 초과 확정은 허용하고 사유·확정자를 기록한다", async () => {
    const vendor = await db.vendor.create({
      data: {
        name: "동시배분업체",
        businessRegNo: "910-81-10001",
        businessRegNoDigits: "9108110001",
      },
    });
    const po = await db.purchaseOrder.create({
      data: {
        poNumber: "PO-T05-1",
        vendorId: vendor.id,
        orderDate: "2026-12-01",
        deliveryLocation: "다이아제약",
        status: "CONFIRMED",
        lines: {
          create: {
            lineCode: "L-T05-1",
            itemName: "동시배분 자재",
            unit: "EA",
            orderQty: 250,
            unitPrice: 100,
            deliveryLocation: "다이아제약",
          },
        },
      },
      include: { lines: true },
    });
    const poLine = po.lines[0];

    const stmt = await db.vendorStatement.create({
      data: {
        yearMonth: "2026-12",
        sourceFileName: "stmt_t05.xlsx",
        vendorId: vendor.id,
        vendorNameRaw: vendor.name,
        lines: {
          create: [
            {
              yearMonth: "2026-12",
              vendorId: vendor.id,
              vendorNameRaw: vendor.name,
              rawItemName: "동시배분 자재",
              unit: "EA",
              billedQty: 200,
              billedUnitPrice: 100,
              billedSupplyAmount: 20000n,
              billedVatAmount: 2000n,
              billedTotalAmount: 22000n,
              sortOrder: 1,
            },
            {
              yearMonth: "2026-12",
              vendorId: vendor.id,
              vendorNameRaw: vendor.name,
              rawItemName: "동시배분 자재",
              unit: "EA",
              billedQty: 200,
              billedUnitPrice: 100,
              billedSupplyAmount: 20000n,
              billedVatAmount: 2000n,
              billedTotalAmount: 22000n,
              sortOrder: 2,
            },
          ],
        },
      },
      include: { lines: true },
    });

    const [alloc1, alloc2] = await Promise.all(
      stmt.lines.map((sl) =>
        db.allocation.create({
          data: {
            yearMonth: "2026-12",
            statementLineId: sl.id,
            poLineId: poLine.id,
            statementQty: 200,
            conversionFactor: 1,
            poUnitQty: 200,
            poUnitPriceSnapshot: 100,
            billedPoUnitPrice: 100,
            unitPriceMatched: true,
            allocatedSupplyAmount: 20000n,
            status: "PROPOSED",
            matchScore: 90,
            reasons: ["TEST"],
          },
        })
      )
    );

    // 1) 두 세션 동시 확정 (사유 없음) → 1건 성공, 1건 409 (잔량 50)
    const settled = await Promise.allSettled([
      allocationMod.decideAllocation({ allocationId: alloc1.id, action: "CONFIRM", decidedBy: "user-A" }),
      allocationMod.decideAllocation({ allocationId: alloc2.id, action: "CONFIRM", decidedBy: "user-B" }),
    ]);
    const ok = settled.filter((s) => s.status === "fulfilled");
    const fail = settled.filter((s) => s.status === "rejected") as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(fail).toHaveLength(1);
    expect(fail[0].reason).toBeInstanceOf(allocationMod.AllocationOverLimitError);
    expect((fail[0].reason as InstanceType<typeof allocationMod.AllocationOverLimitError>).remainingQty).toBe(50);

    // 2) 실패한 배분 행에 초과 사유를 입력하면 확정 허용 + 사유·확정자 기록
    const remainingAllocId = ok[0].status === "fulfilled" && ok[0].value.id === alloc1.id ? alloc2.id : alloc1.id;
    const overridden = await allocationMod.decideAllocation({
      allocationId: remainingAllocId,
      action: "CONFIRM",
      decidedBy: "master-override",
      overrideReason: "인쇄 여유분 과입고 현업 승인",
    });
    expect(overridden.status).toBe("CONFIRMED");
    expect(overridden.decidedBy).toBe("master-override");
    expect(overridden.explanation).toContain("인쇄 여유분 과입고 현업 승인");
  });

  it("04-05 (T10 + 항목4): 수동 이동과 MRP 권고 이동(mrpRunLineIds) 모두 세종 가용재고 잔량을 검사·잠금하여 초과 시 409 차단한다", async () => {
    const itemCode = "T10-MAT-01";
    await db.item.create({
      data: {
        ecountCode: itemCode,
        ecountItemCode: itemCode,
        name: "T10 테스트 자재",
        kind: "MATERIAL",
        unit: "EA",
        stockUnit: "EA",
      },
    });
    const stockImp = await db.stockSnapshotImport.create({
      data: {
        fileSha256: "SHA-T10-TEMP",
        asOf: new Date("2026-12-28T23:59:59.000Z"),
        importedBy: "master-audit",
        rows: { create: { warehouseCode: "W-SJ", itemCode, qty: "1000", usable: true } },
      },
    });

    // 수동 600 + 250 = 850 이동 → 잔량 150
    const r1 = await transfersRoute.POST(
      authed("http://localhost:3001/api/m7/transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manual: { manufacturerId: diaMfrId, materialItemCode: itemCode, qty: 600, transferDate: "2026-12-28" } }),
      })
    );
    expect(r1.status).toBe(201);

    const r2 = await transfersRoute.POST(
      authed("http://localhost:3001/api/m7/transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manual: { manufacturerId: diaMfrId, materialItemCode: itemCode, qty: 250, transferDate: "2026-12-28" } }),
      })
    );
    expect(r2.status).toBe(201);

    // 수동 200 추가 → 409 (잔량 150)
    const r3 = await transfersRoute.POST(
      authed("http://localhost:3001/api/m7/transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manual: { manufacturerId: diaMfrId, materialItemCode: itemCode, qty: 200, transferDate: "2026-12-28" } }),
      })
    );
    expect(r3.status).toBe(409);
    const b3 = await r3.json();
    expect(b3.code).toBe("INSUFFICIENT_SEJONG_STOCK");
    expect(b3.availableQty).toBe(150);

    // MRP 권고 이동(mrpRunLineIds)으로 200 요청 → 동일하게 409 차단 (잔량 150)
    const mrpRun = await db.mrpRun.create({
      data: {
        asOfStockId: stockImp.id,
        inputHash: "in-hash-t10",
        resultHash: "res-hash-t10",
        draftReference: [],
        info: [],
        runBy: "master-audit",
        lines: {
          create: {
            materialItemId: itemCode,
            manufacturerId: diaMfrId,
            grossOpen: "200",
            projectedStock: "0",
            openPurchase: "0",
            netRequirement: "0",
            sejongUsableQty: "1000",
            transferSuggestedQty: "200",
            suggestedQty: "0",
          },
        },
      },
      include: { lines: true },
    });

    const rMrp = await transfersRoute.POST(
      authed("http://localhost:3001/api/m7/transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mrpRunLineIds: [mrpRun.lines[0].id] }),
      })
    );
    expect(rMrp.status).toBe(409);
    const bMrp = await rMrp.json();
    expect(bMrp.code).toBe("INSUFFICIENT_SEJONG_STOCK");
    expect(bMrp.availableQty).toBe(150);
  });

  it("06-03 (T14 · T19 + 항목6): 마감 확정 시 확정자·시각 저장, CLOSED인 달은 재대사뿐 아니라 배분 재실행·확정·거절도 409 차단", async () => {
    const ym = "2026-10";
    const vendor = await db.vendor.create({
      data: { name: "마감잠금업체", businessRegNo: "920-81-10002", businessRegNoDigits: "9208110002" },
    });
    const period = await closingMod.createOrGetClosingPeriod(ym, "T14/T19 테스트");
    await db.internalPurchaseLine.create({
      data: {
        periodId: period.id,
        vendorId: vendor.id,
        vendorNameRaw: vendor.name,
        businessRegNoRaw: vendor.businessRegNo,
        category: "부자재",
        itemName: "단상자",
        spec: "EA",
        quantity: 200,
        unitPrice: 1000,
        supplyAmount: 200_000n,
        vatAmount: 20_000n,
        totalAmount: 220_000n,
        sortOrder: 1,
      },
    });
    const inv2 = await db.hometaxInvoice.create({
      data: {
        periodId: period.id,
        vendorId: vendor.id,
        approvalNo: "20261015-DUP-1",
        officialApprovalNo: "20261015-DUP",
        issueDate: "2026-10-15",
        supplierBizNo: vendor.businessRegNo,
        supplierName: vendor.name,
        supplyAmount: 100_000n,
        vatAmount: 10_000n,
        totalAmount: 110_000n,
      },
    });
    await db.hometaxInvoice.create({
      data: {
        periodId: period.id,
        vendorId: vendor.id,
        approvalNo: "20261015-DUP-2",
        officialApprovalNo: "20261015-DUP",
        issueDate: "2026-10-15",
        supplierBizNo: vendor.businessRegNo,
        supplierName: vendor.name,
        supplyAmount: 100_000n,
        vatAmount: 10_000n,
        totalAmount: 110_000n,
      },
    });

    await closingMod.runPeriodReconciliation(period.id);
    await expect(closingMod.confirmClosingPeriod(period.id, "master-audit")).rejects.toBeInstanceOf(
      closingMod.ClosingConfirmBlockedError
    );

    await db.hometaxInvoice.update({
      where: { id: inv2.id },
      data: { officialApprovalNo: "20261015-UNIQUE" },
    });
    await closingMod.runPeriodReconciliation(period.id);

    // 항목 1: 대사 완료(RECONCILED) → 중복 승인번호가 있는 홈택스 재업로드 → 상태 DRAFT로 리셋 → 확정 거부!
    const dupBuf = await makeHometaxDupXlsxFile(ym, "20261015-REUP-DUP");
    await closingMod.ingestHometaxPurchaseExcel({
      periodId: period.id,
      fileName: "hometax_reupload_dup.xlsx",
      buffer: dupBuf,
    });
    const afterReupload = await db.closingPeriod.findUniqueOrThrow({ where: { id: period.id } });
    expect(afterReupload.status).toBe("DRAFT");
    await expect(closingMod.confirmClosingPeriod(period.id, "master-audit")).rejects.toThrow();

    // 정상 홈택스(중복 없음)로 복구 후 재대사 → 확정 전 엑셀 추출 → 확정(CLOSED) → 확정 후 엑셀 추출 비교 (항목 2)
    await db.hometaxInvoice.deleteMany({ where: { periodId: period.id } });
    await db.hometaxInvoice.create({
      data: {
        periodId: period.id,
        vendorId: vendor.id,
        approvalNo: "20261015-CLEAN-1",
        officialApprovalNo: "20261015-CLEAN-1",
        issueDate: "2026-10-15",
        supplierBizNo: vendor.businessRegNo,
        supplierName: vendor.name,
        supplyAmount: 200_000n,
        vatAmount: 20_000n,
        totalAmount: 220_000n,
      },
    });
    await closingMod.runPeriodReconciliation(period.id);

    const draftBefore = await closingMod.exportPeriodDraftExcel(period.id);
    const resBefore = await db.reconciliationResult.findMany({ where: { periodId: period.id }, orderBy: { id: "asc" } });
    const excBefore = await db.reconciliationException.findMany({ where: { periodId: period.id }, orderBy: { id: "asc" } });

    const confirmed = await closingMod.confirmClosingPeriod(period.id, "master-audit");
    expect(confirmed.period.status).toBe("CLOSED");
    expect(confirmed.period.confirmedBy).toBe("master-audit");
    expect(confirmed.period.confirmedAt).toBeInstanceOf(Date);

    // 항목 2: CLOSED 상태에서 exportPeriodDraftExcel은 재대사하지 않고 저장된 결과로 생성하며 행·합계·대사결과·예외 불변
    const draftAfter = await closingMod.exportPeriodDraftExcel(period.id);
    const wbBefore = new ExcelJS.Workbook();
    await wbBefore.xlsx.load(draftBefore.buffer as unknown as Parameters<typeof wbBefore.xlsx.load>[0]);
    const wbAfter = new ExcelJS.Workbook();
    await wbAfter.xlsx.load(draftAfter.buffer as unknown as Parameters<typeof wbAfter.xlsx.load>[0]);
    const sheetRows = (wb: ExcelJS.Workbook) =>
      wb.worksheets.map((ws) => {
        const rows: unknown[][] = [];
        ws.eachRow((r) => rows.push((r.values as unknown[]).slice(1)));
        return { name: ws.name, rows };
      });
    expect(sheetRows(wbAfter)).toEqual(sheetRows(wbBefore));

    const resAfter = await db.reconciliationResult.findMany({ where: { periodId: period.id }, orderBy: { id: "asc" } });
    const excAfter = await db.reconciliationException.findMany({ where: { periodId: period.id }, orderBy: { id: "asc" } });
    expect(resAfter.map((r) => ({ id: r.id, total: r.hometaxTotal, status: r.status }))).toEqual(
      resBefore.map((r) => ({ id: r.id, total: r.hometaxTotal, status: r.status }))
    );
    expect(excAfter.map((e) => ({ id: e.id, code: e.code, msg: e.message }))).toEqual(
      excBefore.map((e) => ({ id: e.id, code: e.code, msg: e.message }))
    );

    // CLOSED 이후 재대사 409
    await expect(closingMod.runPeriodReconciliation(period.id)).rejects.toBeInstanceOf(
      closingMod.ClosingPeriodLockedError
    );

    // CLOSED인 달의 배분 재실행·확정·거절 모두 409 PERIOD_LOCKED
    const stmt = await db.vendorStatement.create({
      data: {
        yearMonth: ym,
        sourceFileName: "stmt_closed.xlsx",
        vendorId: vendor.id,
        vendorNameRaw: vendor.name,
        lines: {
          create: {
            yearMonth: ym,
            vendorId: vendor.id,
            vendorNameRaw: vendor.name,
            rawItemName: "단상자",
            unit: "EA",
            billedQty: 10,
            billedUnitPrice: 1000,
            billedSupplyAmount: 10000n,
            billedVatAmount: 1000n,
            billedTotalAmount: 11000n,
            sortOrder: 1,
          },
        },
      },
      include: { lines: true },
    });
    const alloc = await db.allocation.create({
      data: {
        yearMonth: ym,
        statementLineId: stmt.lines[0].id,
        poLineId: null,
        statementQty: 10,
        conversionFactor: 1,
        poUnitQty: 10,
        poUnitPriceSnapshot: 1000,
        billedPoUnitPrice: 1000,
        unitPriceMatched: true,
        allocatedSupplyAmount: 10000n,
        status: "PROPOSED",
        matchScore: 80,
        reasons: ["TEST"],
      },
    });

    await expect(allocationMod.executeMonthlyAllocation(ym)).rejects.toMatchObject({
      code: "PERIOD_LOCKED",
      status: 409,
    });
    await expect(
      allocationMod.decideAllocation({ allocationId: alloc.id, action: "CONFIRM", decidedBy: "master-audit" })
    ).rejects.toMatchObject({ code: "PERIOD_LOCKED", status: 409 });
    await expect(
      allocationMod.decideAllocation({ allocationId: alloc.id, action: "REJECT", decidedBy: "master-audit" })
    ).rejects.toMatchObject({ code: "PERIOD_LOCKED", status: 409 });

    // 항목 1: CLOSED인 달에 POST /api/statements (autoAllocate=false 포함) → 409 PERIOD_LOCKED, 기존 명세서·배분 건수/ID 그대로 보존
    const beforeStmts = await db.vendorStatement.findMany({ where: { yearMonth: ym }, select: { id: true } });
    const beforeAllocs = await db.allocation.findMany({ where: { yearMonth: ym }, select: { id: true } });

    for (const autoAllocFlag of ["false", "true"]) {
      const fd = new FormData();
      fd.set("file", await makeStatementXlsxFile(`stmt_locked_${autoAllocFlag}.xlsx`));
      fd.set("yearMonth", ym);
      fd.set("autoAllocate", autoAllocFlag);
      const res = await statementsRoute.POST(
        authed("http://localhost:3001/api/statements", { method: "POST", body: fd }) as unknown as Parameters<typeof statementsRoute.POST>[0]
      );
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.code).toBe("PERIOD_LOCKED");
    }

    const afterStmts = await db.vendorStatement.findMany({ where: { yearMonth: ym }, select: { id: true } });
    const afterAllocs = await db.allocation.findMany({ where: { yearMonth: ym }, select: { id: true } });
    expect(afterStmts).toEqual(beforeStmts);
    expect(afterAllocs).toEqual(beforeAllocs);
  });

  it("02-05 (T18 + 항목2): 300 완료·250 출하 상태에서 290 정정(전체 역분개+재입력 1트랜잭션)은 성공, 200 정정은 409 차단", async () => {
    const fgCode = "FG-T18-01";
    const matCode = "MAT-T18-01";
    const lotNo = "LOT-T18-01";

    const bomVer = await db.bomVersion.create({
      data: {
        finishedItemId: fgCode,
        versionNo: 1,
        status: "DRAFT",
        baseQty: 100,
        contentHash: "hash-t18-audit",
        sourceDoc: "test-t18",
        createdBy: "master-audit",
        batch: {
          create: {
            fileName: "bom_t18.xlsx",
            fileSha256: "SHA-BOM-T18",
            fileBlobKey: "blob-t18",
            templateVersion: "v2",
            status: "VALIDATED",
            header: {},
            uploadedBy: "master-audit",
          },
        },
        lines: {
          create: {
            lineNo: "1",
            stage: "PRIMARY",
            materialItemId: matCode,
            qtyPerBase: "100",
            unit: "EA",
            lossRatePct: "0",
          },
        },
      },
    });
    await db.bomVersion.update({
      where: { id: bomVer.id },
      data: { status: "EFFECTIVE", effectiveAt: new Date() },
    });
    const ruleSet = await db.supplyRuleSet.create({
      data: {
        manufacturerId: diaMfrId,
        versionNo: 1,
        effectiveFrom: new Date("2026-01-01T00:00:00Z"),
        createdBy: "master-audit",
      },
    });

    const po = await db.productionOrder.create({
      data: {
        orderNo: "M7-T18-001",
        manufacturerId: diaMfrId,
        orderedOn: new Date("2026-12-19T00:00:00Z"),
        createdBy: "master-audit",
        lines: {
          create: {
            lineNo: 1,
            finishedItemId: fgCode,
            orderQty: 300,
            dueDate: new Date("2026-12-30T00:00:00Z"),
            status: "DRAFT",
          },
        },
      },
      include: { lines: true },
    });
    const poLine = po.lines[0];

    await db.requirementSnapshot.create({
      data: {
        poLineId: poLine.id,
        bomVersionId: bomVer.id,
        supplyRuleSetId: ruleSet.id,
        orderQty: 300,
        baseQty: 100,
        status: "ACTIVE",
        fixedBy: "master-audit",
        lines: {
          create: {
            bomLineNo: "1",
            materialItemId: matCode,
            stage: "PRIMARY",
            procurementType: "WT_CONSIGNED",
            bomUnit: "EA",
            qtyPerBase: "100",
            lossRatePct: "0",
            containerRule: "PROPORTIONAL",
            stockUnit: "EA",
            conversionFactor: "1",
            grossStockQty: "300",
            tracked: true,
          },
        },
      },
    });
    await db.productionOrderLine.update({
      where: { id: poLine.id },
      data: { status: "CONFIRMED", confirmedBy: "master-audit", confirmedAt: new Date() },
    });

    // 1) 300 완료 등록
    const rComp = await completionsRoute.POST(
      authed(`http://localhost:3001/api/m7/production-lines/${poLine.id}/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          qty: 300,
          completedOn: "2026-12-20",
          sourceKey: "SK-T18-INIT",
          lotNo,
        }),
      }),
      { params: Promise.resolve({ id: poLine.id }) }
    );
    expect(rComp.status).toBe(201);
    const compBody = await rComp.json();
    const initialCompletionId = compBody.completion.id as string;

    const lot = await db.lot.findFirstOrThrow({ where: { normalizedLotNo: lotNo } });
    await db.shipmentReportBatch.create({
      data: {
        fileName: "ship_t18.xlsx",
        fileSha256: "SHA-SHIP-T18-TEMP",
        manufacturerCode: "DIA",
        uploadedBy: "master-audit",
        lines: {
          create: {
            lineNo: 1,
            sourceKey: "SH-T18-1",
            warehouseCode: "W-DIA",
            shipDate: new Date("2026-12-21T00:00:00Z"),
            customerName: "테스트고객",
            rawItemName: fgCode,
            ecountItemCode: fgCode,
            matched: true,
            qty: "250",
            lotNo,
            lotId: lot.id,
          },
        },
      },
    });

    // 2) 300 → 200 정정 시도: 출하 250 > 200 이므로 409 차단!
    const r200 = await completionsRoute.POST(
      authed(`http://localhost:3001/api/m7/production-lines/${poLine.id}/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reversalOfId: initialCompletionId,
          replacementQty: 200,
          completedOn: "2026-12-22",
          sourceKey: "SK-T18-CORR-200",
          lotNo,
        }),
      }),
      { params: Promise.resolve({ id: poLine.id }) }
    );
    expect(r200.status).toBe(409);
    const b200 = await r200.json();
    expect(b200.code).toBe("SHIPPED_QTY_EXCEEDS_COMPLETED");
    expect(b200.projectedCompleted).toBe(200);

    // 항목 2-A: 다른 LOT 번호로 정정 시도 → 400 거부
    const rWrongLot = await completionsRoute.POST(
      authed(`http://localhost:3001/api/m7/production-lines/${poLine.id}/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reversalOfId: initialCompletionId,
          replacementQty: 290,
          completedOn: "2026-12-22",
          sourceKey: "SK-T18-WRONG-LOT",
          lotNo: "OTHER-LOT-999",
        }),
      }),
      { params: Promise.resolve({ id: poLine.id }) }
    );
    expect(rWrongLot.status).toBe(400);

    // 항목 2-B: 발주 300, 완료 300, 출하 250에서 400으로 정정 시도 → 실패 + 완료 기록·차감 전기·completedQty 롤백 확인!
    const compBefore400 = await db.productionCompletion.findMany({ where: { poLineId: poLine.id }, orderBy: { seq: "asc" } });
    const postBefore400 = await db.consumptionPosting.findMany({ where: { completion: { poLineId: poLine.id } }, orderBy: { id: "asc" } });

    const r400 = await completionsRoute.POST(
      authed(`http://localhost:3001/api/m7/production-lines/${poLine.id}/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reversalOfId: initialCompletionId,
          replacementQty: 400,
          completedOn: "2026-12-22",
          sourceKey: "SK-T18-CORR-400",
          lotNo,
        }),
      }),
      { params: Promise.resolve({ id: poLine.id }) }
    );
    expect(r400.status).toBeGreaterThanOrEqual(400);
    const compAfter400 = await db.productionCompletion.findMany({ where: { poLineId: poLine.id }, orderBy: { seq: "asc" } });
    const postAfter400 = await db.consumptionPosting.findMany({ where: { completion: { poLineId: poLine.id } }, orderBy: { id: "asc" } });
    const lineAfter400 = await db.productionOrderLine.findUniqueOrThrow({ where: { id: poLine.id } });
    expect(compAfter400.map((c) => ({ id: c.id, qty: c.qty }))).toEqual(compBefore400.map((c) => ({ id: c.id, qty: c.qty })));
    expect(postAfter400.map((p) => p.id)).toEqual(postBefore400.map((p) => p.id));
    expect(lineAfter400.completedQty).toBe(300);

    // 3) 300 → 290 정정 시도: 전체 역분개(-300) + 재입력(+290) 1트랜잭션 → 290 >= 250 이므로 201 성공!
    const r290 = await completionsRoute.POST(
      authed(`http://localhost:3001/api/m7/production-lines/${poLine.id}/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reversalOfId: initialCompletionId,
          replacementQty: 290,
          completedOn: "2026-12-22",
          sourceKey: "SK-T18-CORR-290",
          lotNo,
        }),
      }),
      { params: Promise.resolve({ id: poLine.id }) }
    );
    expect(r290.status).toBe(201);
    const b290 = await r290.json();
    expect(b290.completion.cumulativeQty).toBe(290);

    const lineAfter = await db.productionOrderLine.findUniqueOrThrow({ where: { id: poLine.id } });
    expect(lineAfter.completedQty).toBe(290);
  });

  it("항목 3 (MRP 이동 중복 안전성): 기존 1건과 신규 2건을 처음·중간·끝 순서로 섞어도 매번 신규 2건 저장, skipped=1", async () => {
    const stockImp = await db.stockSnapshotImport.create({
      data: {
        fileSha256: "SHA-MRP-DEDUP",
        asOf: new Date("2026-12-29T23:59:59.000Z"),
        importedBy: "master-audit",
        rows: {
          create: [
            { warehouseCode: "W-SJ", itemCode: "MAT-ORD-A", qty: "5000", usable: true },
            { warehouseCode: "W-SJ", itemCode: "MAT-ORD-B", qty: "5000", usable: true },
            { warehouseCode: "W-SJ", itemCode: "MAT-ORD-C", qty: "5000", usable: true },
          ],
        },
      },
    });
    for (const code of ["MAT-ORD-A", "MAT-ORD-B", "MAT-ORD-C"]) {
      await db.item.create({
        data: { ecountCode: code, ecountItemCode: code, name: code, kind: "MATERIAL", unit: "EA", stockUnit: "EA" },
      });
    }

    for (const pos of ["start", "middle", "end"] as const) {
      const mrpRun = await db.mrpRun.create({
        data: {
          asOfStockId: stockImp.id,
          inputHash: `in-ord-${pos}`,
          resultHash: `res-ord-${pos}`,
          draftReference: [],
          info: [],
          runBy: "master-audit",
          lines: {
            create: [
              { materialItemId: "MAT-ORD-C", manufacturerId: diaMfrId, grossOpen: "50", projectedStock: "0", openPurchase: "0", netRequirement: "0", sejongUsableQty: "5000", transferSuggestedQty: "50", suggestedQty: "0" },
              { materialItemId: "MAT-ORD-A", manufacturerId: diaMfrId, grossOpen: "50", projectedStock: "0", openPurchase: "0", netRequirement: "0", sejongUsableQty: "5000", transferSuggestedQty: "50", suggestedQty: "0" },
              { materialItemId: "MAT-ORD-B", manufacturerId: diaMfrId, grossOpen: "50", projectedStock: "0", openPurchase: "0", netRequirement: "0", sejongUsableQty: "5000", transferSuggestedQty: "50", suggestedQty: "0" },
            ],
          },
        },
        include: { lines: true },
      });

      const [l0, l1, l2] = mrpRun.lines;
      const existingLine = pos === "start" ? l0 : pos === "middle" ? l1 : l2;
      const newLines = mrpRun.lines.filter((l) => l.id !== existingLine.id);

      // 기존 1건 선등록
      const pre = await transfersRoute.POST(
        authed("http://localhost:3001/api/m7/transfers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mrpRunLineIds: [existingLine.id] }),
        })
      );
      expect(pre.status).toBe(201);

      // 기존 1건의 위치를 처음·중간·끝으로 배치하여 요청
      const orderedIds =
        pos === "start"
          ? [existingLine.id, newLines[0].id, newLines[1].id]
          : pos === "middle"
            ? [newLines[0].id, existingLine.id, newLines[1].id]
            : [newLines[0].id, newLines[1].id, existingLine.id];

      const res = await transfersRoute.POST(
        authed("http://localhost:3001/api/m7/transfers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mrpRunLineIds: orderedIds }),
        })
      );
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.created).toHaveLength(2);
      expect(body.skipped).toBe(1);

      const savedCount = await db.warehouseTransfer.count({
        where: { mrpRunLineId: { in: orderedIds } },
      });
      expect(savedCount).toBe(3);
    }
  });
});
