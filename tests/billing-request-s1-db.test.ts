import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const baseUrl = process.env.M7_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const schema = `s1_alloc_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

describe.skipIf(!baseUrl)("조각 1. 연결 규칙 임시 스키마 PostgreSQL 통합 검증 (#3·#4·#6·#7·#8·동시초과)", () => {
  let db: PrismaClient;
  let admin: pg.Client;
  let allocationMod: typeof import("@/modules/allocation");
  let statementMod: typeof import("@/modules/statement");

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
    process.env.DATABASE_URL = url.toString();
    const g = globalThis as unknown as { prisma?: PrismaClient };
    if (g.prisma) {
      await g.prisma.$disconnect().catch(() => {});
      delete g.prisma;
    }

    const prismaMod = await import("@/lib/prisma");
    db = prismaMod.prisma;
    allocationMod = await import("@/modules/allocation");
    statementMod = await import("@/modules/statement");
  }, 120_000);

  afterAll(async () => {
    if (db) await db.$disconnect().catch(() => {});
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
      await admin.end().catch(() => {});
    }
  });

  it("조각 1 #4: 담당자가 확정한 품명은 VendorItemAlias로 저장되고 다음 달 배분에서 자동 매칭에 쓰인다", async () => {
    const vendor = await db.vendor.create({
      data: {
        name: "별칭학습업체",
        businessRegNo: "810-81-00001",
        businessRegNoDigits: "8108100001",
        billingBasis: "DELIVERY",
      },
    });

    // Month 1 (2026-11): 2 identical qty/price POs -> ambiguous -> human confirms against PO1
    const po1 = await db.purchaseOrder.create({
      data: {
        poNumber: "PO-ALIAS-202611",
        vendorId: vendor.id,
        orderDate: "2026-11-01",
        status: "CONFIRMED",
        lines: {
          create: [
            {
              lineCode: "PO-ALIAS-202611-L01",
              itemName: "인클리어 일본 10P 단상자",
              unit: "ea",
              orderQty: 10000,
              unitPrice: 150,
            },
            {
              lineCode: "PO-ALIAS-202611-L02",
              itemName: "인클리어 중국 10P 단상자",
              unit: "ea",
              orderQty: 10000,
              unitPrice: 150,
            },
          ],
        },
      },
      include: { lines: true },
    });

    await statementMod.ingestStatementRows({
      yearMonth: "2026-11",
      sourceFileName: "2026-11.xlsx",
      rows: [
        {
          rowNumber: 2,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          category: "부자재",
          rawItemName: "JP-10P-CASE",
          spec: "ea",
          unit: "ea",
          billedQty: 10000,
          billedUnitPrice: 150,
          billedSupplyAmount: 1_500_000n,
          billedVatAmount: 150_000n,
          billedTotalAmount: 1_650_000n,
          taxType: "TAXABLE",
          paymentType: "PAID",
          unitPriceBlank: false,
          paymentTypeExplicit: false,
          note: null,
        },
      ],
    });

    await allocationMod.executeMonthlyAllocation("2026-11");
    const novAllocs = await allocationMod.listAllocations("2026-11");
    expect(novAllocs).toHaveLength(1);
    expect(novAllocs[0].status).toBe("PROPOSED");

    const jpPoLine = po1.lines.find((l) => l.lineCode === "PO-ALIAS-202611-L01")!;
    await allocationMod.decideAllocation({
      allocationId: novAllocs[0].id,
      action: "CONFIRM",
      poLineId: jpPoLine.id,
      decidedBy: "tester",
    });

    const aliases = await db.vendorItemAlias.findMany({ where: { vendorId: vendor.id } });
    expect(aliases).toHaveLength(1);
    expect(aliases[0].poItemName).toBe("인클리어 일본 10P 단상자");

    // Month 2 (2026-12): same 2 identical qty/price POs, statement uses "JP-10P-CASE" -> AUTO via learned alias!
    const po2 = await db.purchaseOrder.create({
      data: {
        poNumber: "PO-ALIAS-202612",
        vendorId: vendor.id,
        orderDate: "2026-12-01",
        status: "CONFIRMED",
        lines: {
          create: [
            {
              lineCode: "PO-ALIAS-202612-L01",
              itemName: "인클리어 일본 10P 단상자",
              unit: "ea",
              orderQty: 10000,
              unitPrice: 150,
            },
            {
              lineCode: "PO-ALIAS-202612-L02",
              itemName: "인클리어 중국 10P 단상자",
              unit: "ea",
              orderQty: 10000,
              unitPrice: 150,
            },
          ],
        },
      },
      include: { lines: true },
    });

    await statementMod.ingestStatementRows({
      yearMonth: "2026-12",
      sourceFileName: "2026-12.xlsx",
      rows: [
        {
          rowNumber: 2,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          category: "부자재",
          rawItemName: "JP-10P-CASE",
          spec: "ea",
          unit: "ea",
          billedQty: 10000,
          billedUnitPrice: 150,
          billedSupplyAmount: 1_500_000n,
          billedVatAmount: 150_000n,
          billedTotalAmount: 1_650_000n,
          taxType: "TAXABLE",
          paymentType: "PAID",
          unitPriceBlank: false,
          paymentTypeExplicit: false,
          note: null,
        },
      ],
    });

    await allocationMod.executeMonthlyAllocation("2026-12");
    const decAllocs = await allocationMod.listAllocations("2026-12");
    expect(decAllocs).toHaveLength(1);
    expect(decAllocs[0].status).toBe("AUTO");
    expect(decAllocs[0].poLineId).toBe(po2.lines.find((l) => l.lineCode === "PO-ALIAS-202612-L01")!.id);
  });

  it("조각 1 #7 & #8: 배분 재실행 및 명세서 재업로드 시 변경 없는 확정·거절은 유지되고 변경·신규만 재검토, 빠진 줄 목록 반환", async () => {
    const vendor = await db.vendor.create({
      data: {
        name: "재업로드보존업체",
        businessRegNo: "810-81-00002",
        businessRegNoDigits: "8108100002",
        billingBasis: "DELIVERY",
      },
    });

    const po = await db.purchaseOrder.create({
      data: {
        poNumber: "PO-PRESERVE-202611",
        vendorId: vendor.id,
        orderDate: "2026-11-01",
        status: "CONFIRMED",
        lines: {
          create: [
            {
              lineCode: "PO-PRESERVE-L01",
              itemName: "유지품목A",
              unit: "ea",
              orderQty: 100,
              unitPrice: 1000,
            },
            {
              lineCode: "PO-PRESERVE-L02",
              itemName: "변경품목B",
              unit: "ea",
              orderQty: 200,
              unitPrice: 500,
            },
          ],
        },
      },
      include: { lines: true },
    });

    const lineA = po.lines.find((l) => l.lineCode === "PO-PRESERVE-L01")!;
    const lineB = po.lines.find((l) => l.lineCode === "PO-PRESERVE-L02")!;

    await statementMod.ingestStatementRows({
      yearMonth: "2026-10",
      sourceFileName: "v1.xlsx",
      rows: [
        {
          rowNumber: 2,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          category: "부자재",
          rawItemName: "유지품목A",
          spec: "ea",
          unit: "ea",
          billedQty: 90,
          billedUnitPrice: 1000,
          billedSupplyAmount: 90_000n,
          billedVatAmount: 9_000n,
          billedTotalAmount: 99_000n,
          taxType: "TAXABLE",
          paymentType: "PAID",
          unitPriceBlank: false,
          paymentTypeExplicit: false,
          note: null,
        },
        {
          rowNumber: 3,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          category: "부자재",
          rawItemName: "변경품목B",
          spec: "ea",
          unit: "ea",
          billedQty: 150,
          billedUnitPrice: 500,
          billedSupplyAmount: 75_000n,
          billedVatAmount: 7_500n,
          billedTotalAmount: 82_500n,
          taxType: "TAXABLE",
          paymentType: "PAID",
          unitPriceBlank: false,
          paymentTypeExplicit: false,
          note: null,
        },
        {
          rowNumber: 4,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          category: "부자재",
          rawItemName: "삭제될품목D",
          spec: "ea",
          unit: "ea",
          billedQty: 50,
          billedUnitPrice: 300,
          billedSupplyAmount: 15_000n,
          billedVatAmount: 1_500n,
          billedTotalAmount: 16_500n,
          taxType: "TAXABLE",
          paymentType: "PAID",
          unitPriceBlank: false,
          paymentTypeExplicit: false,
          note: null,
        },
      ],
    });

    await allocationMod.executeMonthlyAllocation("2026-10");
    const initialAllocs = await allocationMod.listAllocations("2026-10");
    const allocA = initialAllocs.find((a) => a.statementLine.rawItemName === "유지품목A")!;
    const allocB = initialAllocs.find((a) => a.statementLine.rawItemName === "변경품목B")!;

    // Confirm A (with KEEP) and Reject B
    await allocationMod.decideAllocation({
      allocationId: allocA.id,
      action: "CONFIRM",
      poLineId: lineA.id,
      remainingAction: "KEEP",
      decidedBy: "master1",
    });
    await allocationMod.decideAllocation({
      allocationId: allocB.id,
      action: "REJECT",
      poLineId: lineB.id,
      decidedBy: "master1",
    });

    // 1) Re-run allocation without statement change -> both CONFIRMED & REJECTED preserved!
    await allocationMod.executeMonthlyAllocation("2026-10");
    const afterRerun = await allocationMod.listAllocations("2026-10");
    expect(afterRerun.find((a) => a.statementLine.rawItemName === "유지품목A")!.status).toBe("CONFIRMED");
    expect(afterRerun.find((a) => a.statementLine.rawItemName === "유지품목A")!.remainingQtyAction).toBe("KEEP");
    expect(afterRerun.find((a) => a.statementLine.rawItemName === "변경품목B")!.status).toBe("REJECTED");

    // 2) Re-upload statement: A unchanged, B qty changed (150 -> 200), C added, D removed
    const reupload = await statementMod.ingestStatementRows({
      yearMonth: "2026-10",
      sourceFileName: "v2.xlsx",
      rows: [
        {
          rowNumber: 2,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          category: "부자재",
          rawItemName: "유지품목A",
          spec: "ea",
          unit: "ea",
          billedQty: 90,
          billedUnitPrice: 1000,
          billedSupplyAmount: 90_000n,
          billedVatAmount: 9_000n,
          billedTotalAmount: 99_000n,
          taxType: "TAXABLE",
          paymentType: "PAID",
          unitPriceBlank: false,
          paymentTypeExplicit: false,
          note: null,
        },
        {
          rowNumber: 3,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          category: "부자재",
          rawItemName: "변경품목B",
          spec: "ea",
          unit: "ea",
          billedQty: 200,
          billedUnitPrice: 500,
          billedSupplyAmount: 100_000n,
          billedVatAmount: 10_000n,
          billedTotalAmount: 110_000n,
          taxType: "TAXABLE",
          paymentType: "PAID",
          unitPriceBlank: false,
          paymentTypeExplicit: false,
          note: null,
        },
        {
          rowNumber: 4,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          category: "부자재",
          rawItemName: "신규품목C",
          spec: "ea",
          unit: "ea",
          billedQty: 10,
          billedUnitPrice: 500,
          billedSupplyAmount: 5_000n,
          billedVatAmount: 500n,
          billedTotalAmount: 5_500n,
          taxType: "TAXABLE",
          paymentType: "PAID",
          unitPriceBlank: false,
          paymentTypeExplicit: false,
          note: null,
        },
      ],
    });

    // Removed line D must be reported
    expect(reupload.removedLines).toHaveLength(1);
    expect(reupload.removedLines[0].rawItemName).toBe("삭제될품목D");

    await allocationMod.executeMonthlyAllocation("2026-10");
    const afterReupload = await allocationMod.listAllocations("2026-10");
    const aAfter = afterReupload.find((a) => a.statementLine.rawItemName === "유지품목A")!;
    const bAfter = afterReupload.find((a) => a.statementLine.rawItemName === "변경품목B")!;
    const cAfter = afterReupload.find((a) => a.statementLine.rawItemName === "신규품목C")!;

    // Unchanged A stays CONFIRMED with original decision
    expect(aAfter.status).toBe("CONFIRMED");
    expect(aAfter.decidedBy).toBe("master1");
    // Changed B is re-evaluated (no longer REJECTED; exact match 200 -> AUTO)
    expect(bAfter.status).toBe("AUTO");
    // New C is evaluated as PROPOSED
    expect(cAfter.status).toBe("PROPOSED");
  });

  it("4장 불변: 발주 하나가 동시 확정 요청으로 잔량보다 많이 연결되지 않는다 (1건 성공 + 1건 409)", async () => {
    const vendor = await db.vendor.create({
      data: {
        name: "동시초과방지업체",
        businessRegNo: "810-81-00003",
        businessRegNoDigits: "8108100003",
        billingBasis: "DELIVERY",
      },
    });

    const po = await db.purchaseOrder.create({
      data: {
        poNumber: "PO-CONC-202611",
        vendorId: vendor.id,
        orderDate: "2026-11-01",
        status: "CONFIRMED",
        lines: {
          create: [
            {
              lineCode: "PO-CONC-L01",
              itemName: "동시검증품목",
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

    await statementMod.ingestStatementRows({
      yearMonth: "2026-09",
      sourceFileName: "conc.xlsx",
      rows: [
        {
          rowNumber: 2,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          category: "부자재",
          rawItemName: "동시검증품목",
          spec: "ea",
          unit: "ea",
          billedQty: 80,
          billedUnitPrice: 1000,
          billedSupplyAmount: 80_000n,
          billedVatAmount: 8_000n,
          billedTotalAmount: 88_000n,
          taxType: "TAXABLE",
          paymentType: "PAID",
          unitPriceBlank: false,
          paymentTypeExplicit: false,
          note: "1차",
        },
        {
          rowNumber: 3,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          category: "부자재",
          rawItemName: "동시검증품목",
          spec: "ea",
          unit: "ea",
          billedQty: 80,
          billedUnitPrice: 1000,
          billedSupplyAmount: 80_000n,
          billedVatAmount: 8_000n,
          billedTotalAmount: 88_000n,
          taxType: "TAXABLE",
          paymentType: "PAID",
          unitPriceBlank: false,
          paymentTypeExplicit: false,
          note: "2차",
        },
      ],
    });

    await allocationMod.executeMonthlyAllocation("2026-09");
    const allocs = await allocationMod.listAllocations("2026-09");
    expect(allocs).toHaveLength(2);
    expect(allocs.every((a) => a.status === "PROPOSED")).toBe(true);

    const results = await Promise.allSettled([
      allocationMod.decideAllocation({
        allocationId: allocs[0].id,
        action: "CONFIRM",
        poLineId: poLine.id,
        decidedBy: "user-1",
      }),
      allocationMod.decideAllocation({
        allocationId: allocs[1].id,
        action: "CONFIRM",
        poLineId: poLine.id,
        decidedBy: "user-2",
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      allocationMod.AllocationOverLimitError
    );

    const confirmedSum = (
      await db.allocation.findMany({
        where: { poLineId: poLine.id, status: { in: ["AUTO", "CONFIRMED"] } },
      })
    ).reduce((s, a) => s + Number(a.poUnitQty), 0);
    expect(confirmedSum).toBe(80);
  });

  it("조각 1 #6: 단가 공란 줄은 확인 필요로 대기하다가 담당자가 무상으로 확정하면 FREE·0원으로 확정되고 재실행에도 유지된다", async () => {
    const vendor = await db.vendor.create({
      data: {
        name: "단가공란업체",
        businessRegNo: "810-81-00004",
        businessRegNoDigits: "8108100004",
        billingBasis: "DELIVERY",
      },
    });

    await statementMod.ingestStatementRows({
      yearMonth: "2026-08",
      sourceFileName: "blank.xlsx",
      rows: [
        {
          rowNumber: 2,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          category: "부자재",
          rawItemName: "패드-소",
          spec: "ea",
          unit: "ea",
          billedQty: 3000,
          billedUnitPrice: 0,
          billedSupplyAmount: 0n,
          billedVatAmount: 0n,
          billedTotalAmount: 0n,
          taxType: "TAXABLE",
          paymentType: "PAID",
          unitPriceBlank: true,
          paymentTypeExplicit: false,
          note: null,
        },
      ],
    });

    await allocationMod.executeMonthlyAllocation("2026-08");
    const before = await allocationMod.listAllocations("2026-08");
    expect(before).toHaveLength(1);
    expect(before[0].status).toBe("PROPOSED");
    expect(before[0].reasons).toContain("BLANK_UNIT_PRICE");

    await allocationMod.decideAllocation({
      allocationId: before[0].id,
      action: "CONFIRM",
      paymentTypeDecision: "FREE",
      decidedBy: "master1",
    });

    await allocationMod.executeMonthlyAllocation("2026-08");
    const after = await allocationMod.listAllocations("2026-08");
    expect(after).toHaveLength(1);
    expect(after[0].status).toBe("CONFIRMED");
    expect(after[0].allocatedSupplyAmount).toBe(0n);
    expect(after[0].statementLine.paymentType).toBe("FREE");
    expect(after[0].statementLine.paymentTypeExplicit).toBe(true);
  });
});
