import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";
import { BOM_HEADER, MATERIAL_HEADER_REQUIRED, SHEET_BOM, SHEET_MATERIALS } from "@/modules/m7/bom/template";
import { findBomTransitionImpacts } from "@/modules/m7/bom/transition";
import { runMrp, type RequirementLine } from "@/modules/m7/mrp";
import { dec } from "@/modules/m7/shared/decimal";

function mkReqLine(
  code: string,
  qtyPerBase: string,
  over: Partial<RequirementLine> = {}
): RequirementLine {
  return {
    id: `RL-${code}`,
    bomLineNo: "1",
    materialItemCode: code,
    stage: "PRIMARY",
    procurementType: "WT_CONSIGNED",
    stockUnit: "EA",
    grossStockQty: dec(0),
    tracked: true,
    baseQty: 100,
    qtyPerBase: dec(qtyPerBase),
    lossRatePct: dec(0),
    containerRule: "PROPORTIONAL",
    innerPerCarton: null,
    bomUnit: "EA",
    conversionFactor: dec(1),
    ...over,
  };
}

describe("MRP 6대 불변 규칙 검증", () => {
  it("1. 이동 권고 실행 후 MRP 재실행 시 같은 이동이 다시 권고되지 않는다", () => {
    const baseInput = {
      today: "2026-12-18",
      stockSnapshotId: "SS1",
      warehouseOf: { M_NN: "W-NN", M_SJ: "W-SJ" },
      storageWarehouseCode: "W-SJ",
      stock: [{ warehouseCode: "W-SJ", itemCode: "MAT1", qty: dec(1000), usable: true }],
      unpostedPostings: [],
      openPurchases: [],
      demands: [
        {
          poLineId: "PO1",
          manufacturerId: "M_NN",
          dueDate: "2026-12-31",
          status: "CONFIRMED" as const,
          orderQty: 800,
          completedQty: 0,
          lines: [mkReqLine("MAT1", "100")],
        },
      ],
    };

    // Before transfer execution: recommends transfer 800, new order 0
    const r1 = runMrp(baseInput);
    expect(r1.lines[0].transferSuggestedQty.toNumber()).toBe(800);
    expect(r1.lines[0].suggestedQty.toNumber()).toBe(0);

    // After executing the 800 transfer (PLANNED/EXPORTED in openTransfers):
    // Re-running MRP must NOT recommend the same transfer again!
    const r2 = runMrp({
      ...baseInput,
      openTransfers: [
        {
          materialItemCode: "MAT1",
          fromWarehouseCode: "W-SJ",
          toWarehouseCode: "W-NN",
          manufacturerId: "M_NN",
          qty: dec(800),
          expectedDate: "2026-12-20",
        },
      ],
    });
    expect(r2.lines[0].sejongUsableQty.toNumber()).toBe(200);
    expect(r2.lines[0].transferSuggestedQty.toNumber()).toBe(0);
    expect(r2.lines[0].suggestedQty.toNumber()).toBe(0);
  });

  it("2. 스냅숏 기준시각 이전 거래는 MRP에서 이중 차감되지 않는다", () => {
    const r = runMrp({
      today: "2026-12-18",
      stockSnapshotId: "SS-1218",
      stockSnapshotAsOf: "2026-12-18",
      warehouseOf: { M_NN: "W-NN" },
      stock: [{ warehouseCode: "W-NN", itemCode: "MAT1", qty: dec(500), usable: true }],
      unpostedPostings: [
        // 2026-12-17 < 2026-12-18 snapshot -> MUST NOT be double-deducted!
        { warehouseCode: "W-NN", itemCode: "MAT1", qty: dec(200), postingDate: "2026-12-17" },
        // 2026-12-18 >= 2026-12-18 snapshot -> deducted
        { warehouseCode: "W-NN", itemCode: "MAT1", qty: dec(100), postingDate: "2026-12-18" },
      ],
      openPurchases: [],
      demands: [
        {
          poLineId: "PO1",
          manufacturerId: "M_NN",
          dueDate: "2026-12-31",
          status: "CONFIRMED",
          orderQty: 600,
          completedQty: 0,
          lines: [mkReqLine("MAT1", "100")],
        },
      ],
    });

    // Projected stock = 500 - 100 = 400 (NOT 500 - 300 = 200)
    expect(r.lines[0].projectedStock.toNumber()).toBe(400);
    expect(r.lines[0].netRequirement.toNumber()).toBe(200);
  });

  it("3. 신규 발주 권고 수량 = MOQ·포장단위로 올림된 값이며, 로스율이 반영된다", () => {
    // orderQty=200, qtyPerBase=100/100=1, lossRatePct=5% -> gross = 210
    // MOQ=200, orderMultiple=50 -> ceil(210/50)*50 = 250
    const r = runMrp({
      today: "2026-12-18",
      stockSnapshotId: "SS1",
      warehouseOf: { M_NN: "W-NN" },
      stock: [],
      unpostedPostings: [],
      openPurchases: [],
      params: () => ({ leadTimeDays: 14, minOrderQty: dec(200), orderMultiple: dec(50) }),
      demands: [
        {
          poLineId: "PO1",
          manufacturerId: "M_NN",
          dueDate: "2026-12-31",
          status: "CONFIRMED",
          orderQty: 200,
          completedQty: 0,
          lines: [mkReqLine("MAT1", "100", { lossRatePct: dec(5) })],
        },
      ],
    });

    expect(r.lines[0].grossOpen.toNumber()).toBe(210);
    expect(r.lines[0].netRequirement.toNumber()).toBe(210);
    expect(r.lines[0].suggestedQty.toNumber()).toBe(250);
  });

  it("4. 납기가 빠른 발주가 공유 세종 재고를 먼저 배정받는다", () => {
    // Shared Sejong stock = 500
    // M_A due 2027-01-20 (later) needs 500, M_B due 2027-01-10 (earlier!) needs 500
    // M_B MUST receive the 500 Sejong transfer first, even though "M_A" < "M_B"!
    const r = runMrp({
      today: "2026-12-18",
      stockSnapshotId: "SS1",
      warehouseOf: { M_A: "W-NN", M_B: "W-DIA", M_SJ: "W-SJ" },
      storageWarehouseCode: "W-SJ",
      stock: [{ warehouseCode: "W-SJ", itemCode: "MAT1", qty: dec(500), usable: true }],
      unpostedPostings: [],
      openPurchases: [],
      demands: [
        {
          poLineId: "PO_LATE",
          manufacturerId: "M_A",
          dueDate: "2027-01-20",
          status: "CONFIRMED",
          orderQty: 500,
          completedQty: 0,
          lines: [mkReqLine("MAT1", "100")],
        },
        {
          poLineId: "PO_EARLY",
          manufacturerId: "M_B",
          dueDate: "2027-01-10",
          status: "CONFIRMED",
          orderQty: 500,
          completedQty: 0,
          lines: [mkReqLine("MAT1", "100")],
        },
      ],
    });

    const earlyLine = r.lines.find((l) => l.manufacturerId === "M_B")!;
    const lateLine = r.lines.find((l) => l.manufacturerId === "M_A")!;
    expect(earlyLine.transferSuggestedQty.toNumber()).toBe(500);
    expect(earlyLine.suggestedQty.toNumber()).toBe(0);
    expect(lateLine.transferSuggestedQty.toNumber()).toBe(0);
    expect(lateLine.suggestedQty.toNumber()).toBe(500);
  });

  it("5. 입고예정일 > 생산시작일(납기-7일)인 미입고 수량은 가용재고에서 제외된다", () => {
    // dueDate = 2027-01-15 -> production start / needDate = 2027-01-08
    // openPurchase expectedDate = 2027-01-10 (> 2027-01-08) -> EXCLUDED from available stock!
    const r = runMrp({
      today: "2026-12-18",
      stockSnapshotId: "SS1",
      warehouseOf: { M_NN: "W-NN" },
      stock: [],
      unpostedPostings: [],
      openPurchases: [
        { materialItemCode: "MAT1", manufacturerId: "M_NN", openQty: dec(500), expectedDate: "2027-01-10" },
      ],
      demands: [
        {
          poLineId: "PO1",
          manufacturerId: "M_NN",
          dueDate: "2027-01-15",
          status: "CONFIRMED",
          orderQty: 500,
          completedQty: 0,
          lines: [mkReqLine("MAT1", "100")],
        },
      ],
    });

    expect(r.lines[0].netRequirement.toNumber()).toBe(500);
    expect(r.lines[0].suggestedQty.toNumber()).toBe(500);
  });

  it("6. 확정 발주 수량 감소 시 이미 발주한 부자재는 '과잉 예정'으로 표시된다", () => {
    // Originally ordered 1,000 EA of MAT1, then confirmed PO reduced to 400 EA
    const r = runMrp({
      today: "2026-12-18",
      stockSnapshotId: "SS1",
      warehouseOf: { M_NN: "W-NN" },
      stock: [{ warehouseCode: "W-NN", itemCode: "MAT1", qty: dec(100), usable: true }],
      unpostedPostings: [],
      openPurchases: [
        { materialItemCode: "MAT1", manufacturerId: "M_NN", openQty: dec(900), expectedDate: "2027-01-01" },
      ],
      demands: [
        {
          poLineId: "PO1",
          manufacturerId: "M_NN",
          dueDate: "2027-01-15",
          status: "CONFIRMED",
          orderQty: 400,
          completedQty: 0,
          lines: [mkReqLine("MAT1", "100")],
        },
      ],
    });

    expect(r.lines[0].suggestedQty.toNumber()).toBe(0);
    expect(r.lines[0].excessPlanned).toBe(true);
    // 100 (stock) + 900 (open PO) - 400 (grossOpen) = 600 excess planned
    expect(r.lines[0].excessQty.toNumber()).toBe(600);
  });
});

const baseUrl = process.env.DATABASE_URL;
const schema = `m7_bom_trans_${process.pid}`;

describe("7. BOM 전환 시 구자재 잔량 표시 및 전환 방식 선택 필수", () => {
  it("순수 함수: 제외되는 구자재에 남은 재고가 있으면 창고별 잔량을 반환한다", () => {
    const impacts = findBomTransitionImpacts(
      "FG1",
      ["OLD_BOX", "SHARED_CAP"],
      ["NEW_BOX", "SHARED_CAP"],
      [
        { warehouseCode: "W-SJ", itemCode: "OLD_BOX", qty: 300, usable: true },
        { warehouseCode: "W-NN", itemCode: "OLD_BOX", qty: 120, usable: true },
        { warehouseCode: "W-SJ", itemCode: "SHARED_CAP", qty: 500, usable: true },
      ]
    );
    expect(impacts).toHaveLength(1);
    expect(impacts[0]).toEqual({
      finishedItemCode: "FG1",
      materialItemCode: "OLD_BOX",
      remainingQty: 420,
      byWarehouse: [
        { warehouseCode: "W-NN", qty: 120 },
        { warehouseCode: "W-SJ", qty: 300 },
      ],
    });
  });

  describe.skipIf(!baseUrl)("PostgreSQL API 통합: 전환 방식 미선택 시 409 차단, 선택 시 적용 및 구자재 보류", () => {
    let db: PrismaClient;
    let admin: pg.Client;
    let uploadRoute: typeof import("@/app/api/m7/bom/upload/route");
    let cookie: string;

    async function makeBomFile(matCode: string, matName: string, fileName: string): Promise<File> {
      const wb = new ExcelJS.Workbook();
      const wsBom = wb.addWorksheet(SHEET_BOM);
      wsBom.addRow([...BOM_HEADER]);
      wsBom.addRow(["FG_T1", "테스트제품", 100, "1", "3차 단상자", matCode, matName, "규격", "", 100, "EA", 0, "", "기준서", "", "src"]);
      const wsMat = wb.addWorksheet(SHEET_MATERIALS);
      wsMat.addRow([...MATERIAL_HEADER_REQUIRED]);
      wsMat.addRow([matCode, "3차 단상자", matName, "규격", "", "EA"]);
      const buf = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
      return new File([buf], fileName, {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
    }

    beforeAll(async () => {
      const url = new URL(baseUrl!);
      url.searchParams.set("schema", schema);
      admin = new pg.Client({ connectionString: baseUrl });
      await admin.connect();
      execFileSync(
        process.execPath,
        [join(process.cwd(), "node_modules/prisma/build/index.js"), "db", "push", "--skip-generate"],
        { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" }
      );
      await admin.query(`SET search_path TO "${schema}"`);
      await admin.query(readFileSync(join(process.cwd(), "prisma/sql/m7_constraints.sql"), "utf8"));
      process.env.DATABASE_URL = url.toString();
      ({ prisma: db } = await import("@/lib/prisma"));
      uploadRoute = await import("@/app/api/m7/bom/upload/route");
      vi.stubEnv("M7_USERS", "bom-tester:test-only:MASTER");
      cookie = `${M7_SESSION_COOKIE}=${createM7SessionToken("bom-tester", "MASTER")}`;

      await db.item.createMany({
        data: [
          { ecountCode: "FG_T1", ecountItemCode: "FG_T1", kind: "FINISHED", category: "제품", name: "테스트제품", unit: "EA", stockUnit: "EA", isActive: true },
          { ecountCode: "OLD_BOX", ecountItemCode: "OLD_BOX", kind: "MATERIAL", category: "부재료", name: "구 단상자", unit: "EA", stockUnit: "EA", isActive: true },
          { ecountCode: "NEW_BOX", ecountItemCode: "NEW_BOX", kind: "MATERIAL", category: "부재료", name: "신 단상자", unit: "EA", stockUnit: "EA", isActive: true },
        ],
      });
      await db.stockSnapshotImport.create({
        data: {
          fileSha256: "bom-trans-stock",
          asOf: new Date("2026-12-18T00:00:00Z"),
          importedBy: "bom-tester",
          rows: { create: [{ warehouseCode: "W-SJ", itemCode: "OLD_BOX", qty: "350", usable: true }] },
        },
      });
    }, 60_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await db?.$disconnect();
      if (admin) {
        try {
          await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        } finally {
          await admin.end();
        }
      }
    });

    it("구자재 잔량(350) 존재 시 transitionMode 없으면 409 BOM_TRANSITION_REQUIRED, 선택 시 적용 + 구자재 보류 처리", async () => {
      // Upload v1 with OLD_BOX
      const f1 = new FormData();
      f1.append("file", await makeBomFile("OLD_BOX", "구 단상자", "bom_v1.xlsx"));
      const r1 = await uploadRoute.POST(new Request("http://localhost/api/m7/bom/upload", { method: "POST", body: f1, headers: { cookie } }));
      expect(r1.status).toBe(200);

      // Upload v2 replacing OLD_BOX -> NEW_BOX WITHOUT transitionMode -> 409!
      const v2File = await makeBomFile("NEW_BOX", "신 단상자", "bom_v2.xlsx");
      const f2 = new FormData();
      f2.append("file", v2File);
      const r2 = await uploadRoute.POST(new Request("http://localhost/api/m7/bom/upload", { method: "POST", body: f2, headers: { cookie } }));
      expect(r2.status).toBe(409);
      const j2 = await r2.json();
      expect(j2.code).toBe("BOM_TRANSITION_REQUIRED");
      expect(j2.impacts[0]).toMatchObject({ materialItemCode: "OLD_BOX", remainingQty: 350 });

      // Upload v2 WITH transitionMode=IMMEDIATE_SWITCH -> 200 & OLD_BOX stock marked usable=false!
      const f3 = new FormData();
      f3.append("file", v2File);
      f3.append("transitionMode", "IMMEDIATE_SWITCH");
      const r3 = await uploadRoute.POST(new Request("http://localhost/api/m7/bom/upload", { method: "POST", body: f3, headers: { cookie } }));
      expect(r3.status).toBe(200);
      const oldStock = await db.stockSnapshotRow.findFirstOrThrow({ where: { itemCode: "OLD_BOX" } });
      expect(oldStock.usable).toBe(false);
    });
  });
});
