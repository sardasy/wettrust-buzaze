// M7-2 소요량 함수: FF-21 골든(인클리어 3P 1,000 = 600 + 400), FF-11 분할 재현성(v2 실데이터, 역분개 포함).
import { describe, expect, it } from "vitest";
import { buildSnapshot, consumptionDelta, cumulativeRequirement, type RequirementSnapshot } from "../../../src/modules/m7/mrp";
import { planCompletion, type Completion, type ProdLine } from "../../../src/modules/m7/production-order";
import { dec, decStr } from "../../../src/modules/m7/shared/decimal";
import { fixturesAvailable } from "../support/fixtures";
import { worldWithEffectiveV2 } from "../support/world";

async function snapshots(orderQty: (base: number) => number) {
  const w = await worldWithEffectiveV2();
  const sejong = w.sets.find((s) => s.manufacturerId === "M-SEJONG")!;
  const out: RequirementSnapshot[] = [];
  for (const v of w.bomRepo.versions.values()) {
    if (v.status !== "EFFECTIVE") continue;
    const r = buildSnapshot({
      id: `S-${v.finishedItemCode}`, newLineId: w.newId, poLine: { id: `L-${v.finishedItemCode}`, finishedItemCode: v.finishedItemCode, orderQty: orderQty(v.baseQty) },
      bom: v, ruleSet: sejong, catalog: w.catalog, fixedBy: "A1", fixedAt: w.clock.now(),
    });
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    out.push(r.snapshot);
  }
  return out;
}

describe.skipIf(!fixturesAvailable)("FF-21 골든: 인클리어 1.7g 카토너용 3P(MJPI000301C1), 1,000개 = 600 + 400", () => {
  const golden: [string, string, string, string][] = [
    ["BLK-INC-000-01", "5100.000", "3060.000", "2040.000"],
    ["WT0001", "3000", "1800", "1200"],
    ["WT0002", "3000", "1800", "1200"],
    ["PKG-INC-000-JP02", "3000", "1800", "1200"],
    ["SBX-INC-003-03", "1000", "600", "400"],
    ["STK-WT-2.5cm-01", "2000", "1200", "800"],
    ["IND-INC-000-07", "1000", "600", "400"],
    ["IBX-WT-000-01", "67", "40", "27"],
    ["RBL-WT-IBL-01", "67", "40", "27"],
    ["OBX-WT-000-JP1", "5", "3", "2"],
    ["RBL-WT-OBL-01", "10", "6", "4"],
    ["ETC-WT-TP-01", "16.000", "9.600", "6.400"],
  ];
  it("소요량 표 12개 값과 일치", async () => {
    const snap = (await snapshots(() => 1000)).find((s) => s.poLineId === "L-MJPI000301C1")!;
    expect(snap.lines).toHaveLength(12);
    for (const [code, total, first, second] of golden) {
      const l = snap.lines.find((x) => x.materialItemCode === code)!;
      const dp = total.includes(".") ? 3 : 0;
      expect([decStr(cumulativeRequirement(l, 1000), dp), decStr(consumptionDelta(l, 0, 600), dp), decStr(consumptionDelta(l, 600, 1000), dp)], code)
        .toEqual([total, first, second]);
    }
    expect(snap.lines.find((x) => x.materialItemCode === "IBX-WT-000-01")?.containerRule).toBe("PER_INNER_BOX");
    expect(snap.lines.find((x) => x.materialItemCode === "ETC-WT-TP-01")?.containerRule).toBe("PER_OUTER_BOX");
  });
});

/** 결정적 의사 난수(mulberry32) */
function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe.skipIf(!fixturesAvailable)("FF-11 분할 소모량의 합 = f(최종 누적)", () => {
  it("v2 적용 완제품 28개 × 무작위 분할 50회(1~10회, 역분개 포함), 어긋남 0건", async () => {
    const snaps = await snapshots((base) => base * 7 + 13);
    expect(snaps).toHaveLength(28);
    const rand = rng(20261217);
    let mismatches = 0;
    let trials = 0;
    for (const s of snaps) {
      for (let t = 0; t < 50; t++) {
        trials++;
        const line: ProdLine = { id: s.poLineId, orderId: "O", lineNo: 1, manufacturerId: "M-SEJONG", finishedItemCode: "", orderQty: s.orderQty, dueDate: "2027-01-31", status: "CONFIRMED", completedQty: 0, confirmedAt: null, confirmedBy: null };
        const done: Completion[] = [];
        const sums = new Map(s.lines.map((l) => [l.id, dec(0)]));
        const parts = 1 + Math.floor(rand() * 10);
        const target = Math.floor(s.orderQty * (1 + rand() * 0.1)); // 초과 생산 110% 이내 포함
        let left = target;
        for (let p = 0; p < parts && left > 0; p++) {
          const qty = p === parts - 1 ? left : Math.max(1, Math.floor(rand() * left));
          const steps: { qty: number; reversalOf?: string }[] = [{ qty }];
          if (rand() < 0.3) steps.push({ qty: -qty, reversalOf: "LAST" }, { qty });
          for (const st of steps) {
            const last = done.at(-1);
            const plan = planCompletion({ ...line, status: done.length ? "IN_PRODUCTION" : "CONFIRMED" }, done, {
              qty: st.qty, completedOn: "2027-01-10", sourceKey: `K${done.length}`, enteredBy: "U", reversalOfId: st.reversalOf ? last!.id : null,
            });
            if (!plan.ok) throw new Error(plan.message);
            const c = { ...plan.completion, id: `C${done.length}` };
            for (const l of s.lines) sums.set(l.id, sums.get(l.id)!.plus(consumptionDelta(l, plan.prevCumulative, c.cumulativeQty)));
            done.push(c);
          }
          left -= qty;
        }
        for (const l of s.lines) if (!sums.get(l.id)!.eq(cumulativeRequirement(l, target))) mismatches++;
      }
    }
    expect(trials).toBe(28 * 50);
    expect(mismatches).toBe(0);
  });

  it("역분개는 정확히 되돌아감, 0을 넘어 내려가거나 110%를 넘으면 거부", async () => {
    const s = (await snapshots(() => 1000)).find((x) => x.poLineId === "L-MJPI000301C1")!;
    const obx = s.lines.find((l) => l.materialItemCode === "OBX-WT-000-JP1")!;
    expect(consumptionDelta(obx, 600, 0).toString()).toBe("-3");
    const line: ProdLine = { id: "L", orderId: "O", lineNo: 1, manufacturerId: "M", finishedItemCode: "F", orderQty: 1000, dueDate: "2027-01-31", status: "CONFIRMED", completedQty: 0, confirmedAt: null, confirmedBy: null };
    expect(planCompletion(line, [], { qty: 1101, completedOn: "2027-01-10", sourceKey: "a", enteredBy: "U" })).toMatchObject({ ok: false, code: "OVER_LIMIT" });
    expect(planCompletion(line, [], { qty: 1100, completedOn: "2027-01-10", sourceKey: "a", enteredBy: "U" })).toMatchObject({ ok: true, newStatus: "COMPLETED" });
    expect(planCompletion(line, [], { qty: -5, completedOn: "2027-01-10", sourceKey: "a", enteredBy: "U" })).toMatchObject({ ok: false, code: "REVERSAL_INVALID" });
    expect(planCompletion(line, [], { qty: 0, completedOn: "2027-01-10", sourceKey: "a", enteredBy: "U" }, { cartons: 3, baseQty: 240 })).toMatchObject({ ok: true, completion: { qty: 720 } });
  });
});
