// M7-2 발주 필요량: FF-12(같은 입력이면 같은 결과 해시), 네팅 규칙(A25·A26).
import { describe, expect, it } from "vitest";
import { type Demand, type MrpInput, runMrp, type RequirementLine } from "../../../src/modules/m7/mrp";
import { dec, decStr } from "../../../src/modules/m7/shared/decimal";
import { fixturesAvailable } from "../support/fixtures";
import { addLine, APPROVER, UPLOADER, worldWithEffectiveV2 } from "../support/world";

function line(code: string, qtyPerBase: string, over: Partial<RequirementLine> = {}): RequirementLine {
  return {
    id: `RL-${code}`, bomLineNo: "1", materialItemCode: code, stage: "PRIMARY", procurementType: "WT_CONSIGNED", stockUnit: "EA",
    grossStockQty: dec(0), tracked: true, baseQty: 100, qtyPerBase: dec(qtyPerBase), lossRatePct: dec(0), containerRule: "PROPORTIONAL",
    innerPerCarton: null, bomUnit: "EA", conversionFactor: dec(1), ...over,
  };
}

const demand = (id: string, due: string, qty: number, lines: RequirementLine[], status: Demand["status"] = "CONFIRMED", completed = 0): Demand => ({
  poLineId: id, manufacturerId: "M-SEJONG", dueDate: due, status, orderQty: qty, completedQty: completed, lines,
});

const shuffle = <T,>(a: T[], seed: number) => {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) { seed = (seed * 9301 + 49297) % 233280; const j = Math.floor((seed / 233280) * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; }
  return r;
};

describe("네팅(A25·A26)", () => {
  const base: MrpInput = {
    today: "2026-12-17",
    stockSnapshotId: "SS1",
    warehouseOf: { "M-SEJONG": "W-SEJONG" },
    stock: [{ warehouseCode: "W-SEJONG", itemCode: "A", qty: dec(150) }],
    unpostedPostings: [{ warehouseCode: "W-SEJONG", itemCode: "A", qty: dec(50) }],
    openPurchases: [{ materialItemCode: "A", manufacturerId: "M-SEJONG", openQty: dec(100), expectedDate: "2027-01-20" }],
    params: () => ({ leadTimeDays: 14, minOrderQty: dec(250), orderMultiple: dec(100) }),
    demands: [
      demand("P2", "2027-02-15", 300, [line("A", "100")]),
      demand("P1", "2027-01-10", 300, [line("A", "100")], "IN_PRODUCTION", 100),
      demand("P0", "2027-01-05", 500, [line("A", "100")], "DRAFT"),
      demand("P3", "2027-01-10", 100, [line("A", "100", { procurementType: "MANUFACTURER_TURNKEY" })]),
    ],
  };

  it("가용 = 스냅숏 − 미반영 차감, 납기순 배정, 필요일 이전 입고 예정만 더함, MOQ·배수 올림분은 다음 라인으로", () => {
    const r = runMrp(base);
    expect(r.lines).toHaveLength(1);
    const l = r.lines[0];
    // P1: 남은 200, 가용 100 → 부족 100 → MOQ 250 → 배수 100 → 300 제안, 남는 200 이월
    // P2(필요일 2/8): 미입고 100 더함 → 가용 300, 남은 300 → 부족 0
    expect([decStr(l.grossOpen, 0), decStr(l.projectedStock, 0), decStr(l.netRequirement, 0), decStr(l.suggestedQty, 0)]).toEqual(["500", "100", "100", "300"]);
    expect([l.needDate, l.orderByDate, l.urgent]).toEqual(["2027-01-03", "2026-12-20", false]);
    expect(r.draftReference.map((d) => [d.materialItemCode, decStr(d.qty, 0)])).toEqual([["A", "500"]]);
    expect(r.info.map((i) => [i.procurementType, decStr(i.qty, 0)])).toEqual([["MANUFACTURER_TURNKEY", "100"]]);
  });

  it("음수 가용은 0으로 보고, 발주 권장일이 지났으면 급함", () => {
    const r = runMrp({ ...base, today: "2026-12-25", stock: [{ warehouseCode: "W-SEJONG", itemCode: "A", qty: dec(-80) }], unpostedPostings: [], openPurchases: [], params: undefined });
    expect(decStr(r.lines[0].projectedStock, 0)).toBe("-80");
    expect(decStr(r.lines[0].netRequirement, 0)).toBe("500");
    expect(r.lines[0].urgent).toBe(true);
  });

  it("FF-12: 행 순서를 섞어도 결과 해시 동일, 입력이 바뀌면 다름", () => {
    const h = runMrp(base).resultHash;
    for (let s = 1; s <= 20; s++) {
      const shuffled = { ...base, demands: shuffle(base.demands, s), stock: shuffle(base.stock, s), openPurchases: shuffle(base.openPurchases, s) };
      expect(runMrp(shuffled).resultHash).toBe(h);
      expect(runMrp(shuffled).inputHash).toBe(runMrp(base).inputHash);
    }
    expect(runMrp({ ...base, stock: [{ warehouseCode: "W-SEJONG", itemCode: "A", qty: dec(151) }] }).resultHash).not.toBe(h);
  });

  it("세종 가용재고(IBX-WT-000-N01 501 EA) — 스냅숏 기준일 이전 EXPORTED 이동은 이중 차감하지 않고, 당일/PLANNED 이동만 선차감한다", () => {
    const mkInput = (openTransfers: MrpInput["openTransfers"]): MrpInput => ({
      today: "2026-12-21",
      stockSnapshotId: "SS-20261221",
      stockSnapshotAsOf: "2026-12-21",
      warehouseOf: { "M-DIA": "W-DIA", "M-SJ": "W-SJ" },
      storageWarehouseCode: "W-SJ",
      stock: [
        { warehouseCode: "W-SJ", itemCode: "IBX-WT-000-N01", qty: dec(501), usable: true },
        { warehouseCode: "W-DIA", itemCode: "IBX-WT-000-N01", qty: dec(0), usable: true },
      ],
      unpostedPostings: [],
      openPurchases: [],
      openTransfers,
      demands: [
        {
          poLineId: "PO-DIA-1",
          manufacturerId: "M-DIA",
          dueDate: "2026-12-30",
          status: "CONFIRMED",
          orderQty: 2060,
          completedQty: 0,
          lines: [line("IBX-WT-000-N01", "100")],
        },
      ],
    });

    // 1) 스냅숏 기준일(2026-12-21) 이전(2026-12-20)에 이미 ECOUNT로 내보낸 EXPORTED 이동은 스냅숏에 반영 완료 → 이중 차감 금지
    const pastExported = runMrp(
      mkInput([
        {
          materialItemCode: "IBX-WT-000-N01",
          fromWarehouseCode: "W-SJ",
          toWarehouseCode: "W-DIA",
          manufacturerId: "M-DIA",
          qty: dec(501),
          expectedDate: "2026-12-20",
          status: "EXPORTED",
        },
      ])
    );
    expect(decStr(pastExported.lines[0].sejongUsableQty, 0)).toBe("501");
    expect(decStr(pastExported.lines[0].transferSuggestedQty, 0)).toBe("501");
    expect(decStr(pastExported.lines[0].suggestedQty, 0)).toBe("1559");

    // 2) 스냅숏 기준일 당일(2026-12-21) EXPORTED 이동 511 EA(10 + 501)는 미반영 진행중 이동 → 세종 선차감(0), 제조소 입고예정 반영
    const sameDayExported = runMrp(
      mkInput([
        {
          materialItemCode: "IBX-WT-000-N01",
          fromWarehouseCode: "W-SJ",
          toWarehouseCode: "W-DIA",
          manufacturerId: "M-DIA",
          qty: dec(10),
          expectedDate: "2026-12-21",
          status: "EXPORTED",
        },
        {
          materialItemCode: "IBX-WT-000-N01",
          fromWarehouseCode: "W-SJ",
          toWarehouseCode: "W-DIA",
          manufacturerId: "M-DIA",
          qty: dec(501),
          expectedDate: "2026-12-21",
          status: "EXPORTED",
        },
      ])
    );
    expect(decStr(sameDayExported.lines[0].sejongUsableQty, 0)).toBe("0");
    expect(decStr(sameDayExported.lines[0].transferSuggestedQty, 0)).toBe("0");
    expect(decStr(sameDayExported.lines[0].suggestedQty, 0)).toBe("1549");

    // 3) 아직 내보내지 않은 PLANNED 이동은 날짜와 무관하게 선차감 유지
    const plannedOld = runMrp(
      mkInput([
        {
          materialItemCode: "IBX-WT-000-N01",
          fromWarehouseCode: "W-SJ",
          toWarehouseCode: "W-DIA",
          manufacturerId: "M-DIA",
          qty: dec(200),
          expectedDate: "2026-12-20",
          status: "PLANNED",
        },
      ])
    );
    expect(decStr(plannedOld.lines[0].sejongUsableQty, 0)).toBe("301");
    expect(decStr(plannedOld.lines[0].transferSuggestedQty, 0)).toBe("301");
    expect(decStr(plannedOld.lines[0].suggestedQty, 0)).toBe("1559");
  });
});

describe.skipIf(!fixturesAvailable)("FF-12 앱 경유: v2 실데이터 생산발주 6건으로 MRP 두 번", () => {
  it("같은 입력이면 같은 해시, 저장됨", async () => {
    const w = await worldWithEffectiveV2();
    const plan: [string, string, number, string][] = [
      ["S1", "MJPI000301C1", 2400, "2027-01-20"], ["S2", "MJPI001001C1", 960, "2027-01-25"], ["S3", "GJPRB00301C1", 1200, "2027-02-05"],
      ["D1", "GJPDS00401C0", 1440, "2027-01-31"], ["D2", "GJPDS02001C0", 640, "2027-02-10"], ["S4", "MJPI000301C1", 1000, "2027-02-20"],
    ];
    for (const [id, fg, qty, due] of plan) {
      await addLine(w, { id, fg, mfr: id.startsWith("D") ? "M-DIA" : "M-SEJONG", qty, due });
      await w.planning.confirmLine(id, APPROVER);
    }
    await w.planning.registerCompletion("S1", { qty: 1200, completedOn: "2026-12-16", sourceKey: "S1-a", enteredBy: UPLOADER });
    const r1 = await w.planning.runMrp(UPLOADER);
    const r2 = await w.planning.runMrp(UPLOADER);
    expect(r1.resultHash).toBe(r2.resultHash);
    expect(w.store.runs).toHaveLength(2);
    // 아웃박스 OBX-WT-000-JP1(세종): MJPI000301C1 S1 남은 5 + S4 5, MJPI001001C1(기준 96) S2 10, GJPRB00301C1(기준 240) S3 5 = 25
    // 재고 스냅숏 없음, 미반영 차감 5 → 가용 −5 → 0으로 봄
    const obx = r1.lines.find((l) => l.materialItemCode === "OBX-WT-000-JP1" && l.manufacturerId === "M-SEJONG")!;
    expect(decStr(obx.grossOpen, 0)).toBe("25");
    expect(decStr(obx.projectedStock, 0)).toBe("-5");
    expect(decStr(obx.suggestedQty, 0)).toBe("25");
    // 고객사 사급 단상자는 정보 줄에만
    expect(r1.lines.some((l) => l.materialItemCode === "SBX-DSP-004-02")).toBe(false);
    expect(r1.info.some((l) => l.materialItemCode === "SBX-DSP-004-02" && l.procurementType === "CUSTOMER_CONSIGNED")).toBe(true);
  });
});
