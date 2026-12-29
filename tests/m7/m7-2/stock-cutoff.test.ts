// ADR-004 창고별 재고 기준일 — 순수 계산과 메모리 저장소로 FF-STK-1~6을 확인합니다.
import { beforeEach, describe, expect, it } from "vitest";
import type { ConsumptionPosting } from "../../../src/modules/m7/consumption";
import { type MrpInput, type OpenPurchasePort, type OpenTransfer, type RequirementLine, runMrp } from "../../../src/modules/m7/mrp";
import { type Decimal, dec } from "../../../src/modules/m7/shared/decimal";
import { addLine, buildWorld } from "../support/world";

const at = (ymd: string) => new Date(`${ymd}T23:59:59+09:00`);
const row = (warehouseCode: string, qty: number, itemCode = "MAT") => ({ warehouseCode, itemCode, qty: dec(qty) });
const reqLine = (): RequirementLine => ({
  id: "RL-1", bomLineNo: "1", materialItemCode: "MAT", stage: "PRIMARY", procurementType: "WT_CONSIGNED", stockUnit: "EA",
  grossStockQty: dec(0), tracked: true, baseQty: 100, qtyPerBase: dec(100), lossRatePct: dec(0), containerRule: "PROPORTIONAL",
  innerPerCarton: null, bomUnit: "EA", conversionFactor: dec(1),
});
const posting = (id: string, warehouseCode: string, qty: number, postingDate: string, status: ConsumptionPosting["status"] = "PENDING_EXPORT"): ConsumptionPosting => ({
  id, completionId: `C-${id}`, requirementLineId: "RL-1", materialItemCode: "MAT", warehouseCode, qty: dec(qty), unit: "EA", postingDate, status, exportBatchId: null,
});

type Receipt = { materialItemCode: string; manufacturerId: string; qty: Decimal; receivedOn: string };

/** 뉴앤뉴·세종에서 MAT를 150개씩 쓰는 확정 발주가 있는 세계. */
async function world(receipts: Receipt[] = [], open: Awaited<ReturnType<OpenPurchasePort["listOpen"]>> = []) {
  const openPurchases: OpenPurchasePort = { listOpen: async () => open, listReceipts: async () => receipts };
  const w = await buildWorld({ now: new Date("2026-12-28T03:00:00Z"), catalogItems: [], openPurchases });
  for (const [id, mfr] of [["L-NEW", "M-NEWNNEW"], ["L-DIA", "M-DIA"]] as const) {
    await addLine(w, { id, fg: "FG", mfr, qty: 150, due: "2027-02-01" });
    const line = (await w.store.getLine(id))!;
    await w.store.saveSnapshot({
      id: `S-${id}`, poLineId: id, bomVersionId: "B", supplyRuleSetId: "R", orderQty: 150, baseQty: 100, calcVersion: "MRP-1", status: "ACTIVE",
      fixedAt: w.clock.now(), fixedBy: "T", reason: null, lines: [reqLine()], warnings: [],
    }, { ...line, status: "CONFIRMED" });
  }
  let n = 0;
  const upload = (rows: ReturnType<typeof row>[], ymd: string) =>
    w.planning.importStockSnapshot(new Uint8Array([++n]), rows, { takenAt: at(ymd), replaceWarehouses: [...new Set(rows.map((r) => r.warehouseCode))] });
  const view = async () => {
    const r = await w.planning.calculateMrp();
    return Object.fromEntries(r.lines.map((l) => [l.manufacturerId, {
      projected: l.projectedStock.toNumber(), sejong: l.sejongUsableQty.toNumber(), transfer: l.transferSuggestedQty.toNumber(), buy: l.suggestedQty.toNumber(),
    }]));
  };
  return { ...w, upload, view };
}

describe("ADR-004 창고별 재고 기준일", () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeEach(async () => { w = await world(); });

  it("FF-STK-1: 세종만 새로 올려도 뉴앤뉴·다이아의 예상재고와 발주 권고가 그대로다", async () => {
    await w.upload([row("W-SEJONG", 0), row("W-NEWNNEW", 100), row("W-DIA", 100)], "2026-12-20");
    w.store.postingList.push(posting("1", "W-NEWNNEW", 70, "2026-12-24"));
    const before = await w.view();
    expect(before["M-NEWNNEW"]).toMatchObject({ projected: 30, buy: 120 });

    await w.upload([row("W-SEJONG", 0)], "2026-12-28");
    expect(await w.view()).toEqual(before);
    // ECOUNT로 내보낸 뒤 다시 전체를 올리면 뉴앤뉴 차감이 반영된 재고로 바뀝니다.
    await w.planning.exportDeductions("T");
    await w.upload([row("W-SEJONG", 0), row("W-NEWNNEW", 30), row("W-DIA", 100)], "2026-12-28");
    expect(await w.view()).toEqual(before);
  });

  it("FF-STK-1: 이어받기를 여러 번 해도 원래 기준일을 잃지 않는다", async () => {
    await w.upload([row("W-SEJONG", 0), row("W-NEWNNEW", 100), row("W-DIA", 100)], "2026-12-20");
    w.store.postingList.push(posting("1", "W-NEWNNEW", 70, "2026-12-24"));
    for (const d of ["2026-12-25", "2026-12-26", "2026-12-27"]) await w.upload([row("W-SEJONG", 0)], d);
    expect((await w.view())["M-NEWNNEW"].projected).toBe(30);
  });

  it("최신 파일보다 이른 날짜라도 그 창고에서 가장 새로우면 반영하고, 더 오래된 창고 자료는 무시한다", async () => {
    await w.upload([row("W-NEWNNEW", 10), row("W-DIA", 10)], "2026-12-10");
    await w.upload([row("W-SEJONG", 0)], "2026-12-28");
    await w.upload([row("W-NEWNNEW", 60), row("W-SEJONG", 999)], "2026-12-20");
    const v = await w.view();
    expect(v["M-NEWNNEW"]).toMatchObject({ projected: 60, sejong: 0 });
    await w.upload([row("W-NEWNNEW", 5)], "2026-12-15");
    expect(await w.view()).toEqual(v);
  });

  it("FF-STK-2: 기준일 이후 입고는 예상재고에 더하고, 받은 수량을 다시 권고하지 않는다", async () => {
    const receipts: Receipt[] = [];
    const open = [{ materialItemCode: "MAT", manufacturerId: "M-NEWNNEW", openQty: dec(20), expectedDate: "2026-12-26" }];
    w = await world(receipts, open);
    await w.upload([row("W-SEJONG", 0), row("W-NEWNNEW", 100), row("W-DIA", 0)], "2026-12-20");
    expect((await w.view())["M-NEWNNEW"]).toMatchObject({ projected: 100, buy: 30 });
    // 20개 입고 확인: 미입고 잔량이 0이 되고 입고가 생김
    open.length = 0;
    receipts.push({ materialItemCode: "MAT", manufacturerId: "M-NEWNNEW", qty: dec(20), receivedOn: "2026-12-26" });
    expect((await w.view())["M-NEWNNEW"]).toMatchObject({ projected: 120, buy: 30 });
    // 입고가 들어 있는 재고를 올리면 두 번 더하지 않음
    await w.upload([row("W-NEWNNEW", 120)], "2026-12-28");
    expect((await w.view())["M-NEWNNEW"]).toMatchObject({ projected: 120, buy: 30 });
  });

  it("FF-STK-2: 세종 입고는 이동 가능한 재고가 되고, 반품은 뺀다", async () => {
    w = await world([
      { materialItemCode: "MAT", manufacturerId: "M-SEJONG", qty: dec(50), receivedOn: "2026-12-26" },
      { materialItemCode: "MAT", manufacturerId: "M-SEJONG", qty: dec(-10), receivedOn: "2026-12-27" },
      { materialItemCode: "MAT", manufacturerId: "M-SEJONG", qty: dec(900), receivedOn: "2026-12-19" },
    ]);
    await w.upload([row("W-SEJONG", 0), row("W-NEWNNEW", 150), row("W-DIA", 100)], "2026-12-20");
    expect((await w.view())["M-DIA"]).toEqual({ projected: 100, sejong: 40, transfer: 40, buy: 10 });
  });

  it("FF-STK-3: 반영 완료를 눌러도 새 재고를 올리기 전까지 예상재고가 그대로다", async () => {
    await w.upload([row("W-SEJONG", 0), row("W-NEWNNEW", 100), row("W-DIA", 100)], "2026-12-20");
    w.store.postingList.push(posting("1", "W-NEWNNEW", 70, "2026-12-24"));
    const before = await w.view();
    const batch = (await w.planning.exportDeductions("T"))!;
    expect(await w.view()).toEqual(before);
    await w.planning.confirmExport(batch.id, "T");
    expect(w.store.postingList[0].status).toBe("CONFIRMED_IN_ECOUNT");
    expect(await w.view()).toEqual(before);
    await w.upload([row("W-NEWNNEW", 30)], "2026-12-28");
    expect(await w.view()).toEqual(before);
  });

  it("FF-STK-5: 기준일 전날까지는 반영됨, 당일부터는 미반영이다", async () => {
    await w.upload([row("W-SEJONG", 0), row("W-NEWNNEW", 100), row("W-DIA", 100)], "2026-12-20");
    w.store.postingList.push(posting("1", "W-NEWNNEW", 1, "2026-12-19", "EXPORTED"), posting("2", "W-NEWNNEW", 10, "2026-12-20"), posting("3", "W-NEWNNEW", 20, "2026-12-21"));
    expect((await w.view())["M-NEWNNEW"].projected).toBe(70);
  });

  it("FF-STK-8: 아직 ECOUNT로 내보내지 않은 차감은 재고 기준일보다 앞서도 계속 뺀다", async () => {
    await w.upload([row("W-SEJONG", 0), row("W-NEWNNEW", 100), row("W-DIA", 100)], "2026-12-20");
    // 12-10 생산을 재고 업로드 뒤에 늦게 입력
    w.store.postingList.push(posting("1", "W-NEWNNEW", 70, "2026-12-10"));
    const before = await w.view();
    expect(before["M-NEWNNEW"]).toMatchObject({ projected: 30, buy: 120 });
    // 늦은 차감을 내보내고 반영 완료를 눌러도, 새 재고를 올리기 전에는 그대로
    w.clock.advanceDays(0.01);
    const batch = (await w.planning.exportDeductions("T"))!;
    expect(await w.view()).toEqual(before);
    await w.planning.confirmExport(batch.id, "T");
    expect(await w.view()).toEqual(before);
    // 내보낸 뒤 올린 재고에는 들어 있으므로 다시 빼지 않음
    w.clock.advanceDays(0.01);
    await w.upload([row("W-NEWNNEW", 30)], "2026-12-28");
    expect(await w.view()).toEqual(before);
  });

  it("FF-STK-8: 다른 창고만 새로 올리면 늦은 차감의 판단이 바뀌지 않는다", async () => {
    await w.upload([row("W-SEJONG", 0), row("W-NEWNNEW", 100), row("W-DIA", 100)], "2026-12-20");
    w.store.postingList.push(posting("1", "W-NEWNNEW", 70, "2026-12-10"));
    w.clock.advanceDays(0.01);
    await w.planning.exportDeductions("T");
    w.clock.advanceDays(0.01);
    await w.upload([row("W-SEJONG", 0)], "2026-12-28");
    expect((await w.view())["M-NEWNNEW"].projected).toBe(30);
  });

  it("FF-STK-4: 음수 재고 예외도 창고이동을 창고별 기준일로 계산한다", async () => {
    const run = async (transfers: OpenTransfer[], dia = 50, diaDate = "2026-12-20") => {
      w = await world([{ materialItemCode: "MAT", manufacturerId: "M-DIA", qty: dec(20), receivedOn: "2026-12-27" }]);
      (w.store as { openTransfers?: () => Promise<OpenTransfer[]> }).openTransfers = async () => transfers;
      await w.upload([row("W-SEJONG", 100), row("W-DIA", dia)], diaDate);
      const r = await w.planning.registerCompletion("L-DIA", { qty: 150, completedOn: "2026-12-28", sourceKey: "K", enteredBy: "T" });
      return r.duplicate ? null : r.issues.map((x) => x.expected?.toNumber());
    };
    const t = (over: Partial<OpenTransfer> = {}): OpenTransfer => ({
      materialItemCode: "MAT", fromWarehouseCode: "W-SEJONG", toWarehouseCode: "W-DIA", manufacturerId: "M-DIA", qty: dec(80), expectedDate: "2026-12-26", status: "EXPORTED", ...over,
    });
    expect(await run([])).toEqual([-80]);
    expect(await run([t()])).toEqual([]); // 50 + 입고 20 + 이동 80 = 150
    expect(await run([t({ qty: dec(79) })])).toEqual([-1]);
    expect(await run([t({ status: "PLANNED" })])).toEqual([-80]); // 아직 보내지 않은 이동은 도착한 것으로 보지 않음
    expect(await run([t({ expectedDate: "2026-12-19" })])).toEqual([-80]); // 다이아 재고에 이미 들어 있음
  });
});

describe("ADR-004 네팅 순수 함수", () => {
  const input = (over: Partial<MrpInput>): MrpInput => ({
    today: "2026-12-28", stockSnapshotId: "SS", warehouseOf: { "M-DIA": "W-DIA", "M-SJ": "W-SJ" }, storageWarehouseCode: "W-SJ",
    stock: [row("W-SJ", 100), row("W-DIA", 0)], unpostedPostings: [], openPurchases: [],
    demands: [{ poLineId: "P", manufacturerId: "M-DIA", dueDate: "2027-02-01", status: "CONFIRMED", orderQty: 100, completedQty: 0, lines: [reqLine()] }],
    ...over,
  });
  const transfer = (over: Partial<OpenTransfer> = {}): OpenTransfer => ({
    materialItemCode: "MAT", fromWarehouseCode: "W-SJ", toWarehouseCode: "W-DIA", manufacturerId: "M-DIA", qty: dec(40), expectedDate: "2026-12-24", status: "EXPORTED", ...over,
  });
  const run = (sj: string, dia: string, t = transfer()) => {
    const l = runMrp(input({ stockAsOfByWarehouse: { "W-SJ": sj, "W-DIA": dia }, openTransfers: [t] })).lines[0];
    return { sejong: l.sejongUsableQty.toNumber(), transfer: l.transferSuggestedQty.toNumber(), buy: l.suggestedQty.toNumber() };
  };

  it("FF-STK-4: 이동은 보내는 창고와 받는 창고의 기준일을 각각 적용한다", () => {
    // 세종만 새 재고(이동분이 빠진 100): 다시 빼지 않고, 다이아 입고 예정 40은 유지
    expect(run("2026-12-28", "2026-12-20")).toEqual({ sejong: 100, transfer: 60, buy: 0 });
    // 다이아만 새 재고: 세종에서는 빼고, 다이아에는 다시 더하지 않음
    expect(run("2026-12-20", "2026-12-28")).toEqual({ sejong: 60, transfer: 60, buy: 40 });
    expect(run("2026-12-20", "2026-12-20")).toEqual({ sejong: 60, transfer: 60, buy: 0 });
    expect(run("2026-12-28", "2026-12-28")).toEqual({ sejong: 100, transfer: 100, buy: 0 });
    // 아직 내보내지 않은 이동은 기준일과 관계없이 진행 중
    expect(run("2026-12-28", "2026-12-28", transfer({ status: "PLANNED" }))).toEqual({ sejong: 60, transfer: 60, buy: 0 });
  });

  it("FF-STK-6: 모든 창고의 기준일이 같으면 단일 기준일 계산과 결과 해시가 같다", () => {
    const common = {
      stock: [row("W-SJ", 100), row("W-DIA", 30)],
      unpostedPostings: [["W-DIA", 5, "2026-12-19"], ["W-DIA", 7, "2026-12-20"], ["W-SJ", 9, "2026-12-22"]].map(([wh, q, d]) => ({ warehouseCode: wh as string, itemCode: "MAT", qty: dec(q as number), postingDate: d as string })),
      openTransfers: [transfer({ qty: dec(11), expectedDate: "2026-12-19" }), transfer({ qty: dec(13) })],
      openPurchases: [{ materialItemCode: "MAT", manufacturerId: "M-DIA", openQty: dec(3), expectedDate: "2026-12-30" }],
    };
    const single = runMrp(input({ ...common, stockSnapshotAsOf: "2026-12-20" }));
    const each = runMrp(input({ ...common, stockAsOfByWarehouse: { "W-SJ": "2026-12-20", "W-DIA": "2026-12-20" } }));
    expect(each.resultHash).toBe(single.resultHash);
    expect(each.lines[0].projectedStock.toNumber()).toBe(23);
  });

  it("기준일이나 입고가 바뀌면 입력 해시도 바뀐다", () => {
    const a = runMrp(input({ stockAsOfByWarehouse: { "W-SJ": "2026-12-20", "W-DIA": "2026-12-20" } })).inputHash;
    expect(runMrp(input({ stockAsOfByWarehouse: { "W-SJ": "2026-12-21", "W-DIA": "2026-12-20" } })).inputHash).not.toBe(a);
    expect(runMrp(input({ stockAsOfByWarehouse: { "W-SJ": "2026-12-20", "W-DIA": "2026-12-20" }, receipts: [{ warehouseCode: "W-DIA", itemCode: "MAT", qty: dec(1), receivedOn: "2026-12-21" }] })).inputHash).not.toBe(a);
  });
});
