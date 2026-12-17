// M7-2 생산발주 → 스냅숏 → 완료 → 차감 전기 → ECOUNT 엑셀 → 대조. v2 실데이터로 적용한 BOM 위에서 돌립니다.
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { readFileSync } from "node:fs";
import { applyA21, addLine, APPROVER, ruleSets, UPLOADER, worldWithEffectiveV2 } from "../support/world";
import { catalogAfterRegistration, fixturesAvailable, V2_PATH } from "../support/fixtures";
import { readWorkbook } from "../../../src/modules/m7/excel-io";
import { closeIssue, dailyAlerts, reconcileDaily, reconcileMonthlyReturn, lossRateReviewCandidates, tolerance } from "../../../src/modules/m7/consumption";
import { dec, decStr } from "../../../src/modules/m7/shared/decimal";
import type { SupplyRuleSet } from "../../../src/modules/m7/supply-rule";

const FG = "MJPI000301C1"; // 인클리어 3P, 기준수량 240

describe.skipIf(!fixturesAvailable)("라인 확정과 스냅숏(FF-13·FF-17·FF-18·A32)", () => {
  it("승인자만 확정, 확정하면 ACTIVE 스냅숏이 하나 생기고 BOM 버전·규칙 세트가 고정됨", async () => {
    const w = await worldWithEffectiveV2();
    await addLine(w, { id: "L1", fg: FG, mfr: "M-SEJONG", qty: 1000, due: "2027-01-31" });
    await expect(w.planning.confirmLine("L1", UPLOADER)).rejects.toMatchObject({ code: "NOT_APPROVER" });
    const snap = await w.planning.confirmLine("L1", APPROVER);
    expect(snap).toMatchObject({ status: "ACTIVE", supplyRuleSetId: "RS-SEJONG-1", orderQty: 1000, baseQty: 240 });
    expect((await w.store.getLine("L1"))?.status).toBe("CONFIRMED");
    expect(w.store.snapshots.filter((s) => s.poLineId === "L1" && s.status === "ACTIVE")).toHaveLength(1);
  });

  it("FF-13(메모리): 스냅숏 없는 라인에는 완료를 넣을 수 없음", async () => {
    const w = await worldWithEffectiveV2();
    await addLine(w, { id: "L1", fg: FG, mfr: "M-SEJONG", qty: 1000, due: "2027-01-31" });
    await w.store.saveLine({ ...(await w.store.getLine("L1"))!, status: "CONFIRMED" });
    await expect(w.planning.registerCompletion("L1", { qty: 10, completedOn: "2027-01-10", sourceKey: "R1", enteredBy: UPLOADER })).rejects.toMatchObject({ code: "NO_SNAPSHOT" });
  });

  it("FF-17: 검증 안 된 단위 환산이 있으면 확정 거부, 자재 목록 표시", async () => {
    const items = applyA21((await catalogAfterRegistration()).all()).map((i) => (i.ecountCode === "BLK-INC-000-01" ? { ...i, stockUnit: "kg" } : i));
    const w = await worldWithEffectiveV2({ catalogItems: items, conversions: [{ itemCode: "BLK-INC-000-01", bomUnit: "g", factor: dec("0.001"), verifiedBy: null, verifiedAt: null }] });
    await addLine(w, { id: "L1", fg: FG, mfr: "M-SEJONG", qty: 1000, due: "2027-01-31" });
    const err = await w.planning.confirmLine("L1", APPROVER).catch((e) => e);
    expect(err.code).toBe("SNAPSHOT_REJECTED");
    expect(err.details).toEqual([{ code: "UNVERIFIED_CONVERSION", materialItemCode: "BLK-INC-000-01", message: expect.any(String) }]);
    expect((await w.store.getLine("L1"))?.status).toBe("DRAFT");
  });

  it("FF-17: 검증된 환산은 재고 단위로 바꿔 계산(1,224 g/카톤 → 1,000개 5.100 kg)", async () => {
    const items = applyA21((await catalogAfterRegistration()).all()).map((i) => (i.ecountCode === "BLK-INC-000-01" ? { ...i, stockUnit: "kg" } : i));
    const w = await worldWithEffectiveV2({ catalogItems: items, conversions: [{ itemCode: "BLK-INC-000-01", bomUnit: "g", factor: dec("0.001"), verifiedBy: APPROVER, verifiedAt: new Date() }] });
    await addLine(w, { id: "L1", fg: FG, mfr: "M-SEJONG", qty: 1000, due: "2027-01-31" });
    const snap = await w.planning.confirmLine("L1", APPROVER);
    expect(decStr(snap.lines.find((l) => l.materialItemCode === "BLK-INC-000-01")!.grossStockQty, 3)).toBe("5.100");
  });

  it("FF-18: 공급 규칙에 매칭되지 않는 자재가 있으면 확정 거부", async () => {
    const sets: SupplyRuleSet[] = ruleSets(new Date("2026-12-01T00:00:00Z")).map((s) => (s.manufacturerId === "M-SEJONG" ? { ...s, defaultType: null } : s));
    const w = await worldWithEffectiveV2({ ruleSets: sets });
    await addLine(w, { id: "L1", fg: FG, mfr: "M-SEJONG", qty: 1000, due: "2027-01-31" });
    const err = await w.planning.confirmLine("L1", APPROVER).catch((e) => e);
    expect(err.code).toBe("SNAPSHOT_REJECTED");
    expect(err.details.every((e: { code: string }) => e.code === "UNMATCHED_SUPPLY_RULE")).toBe(true);
    expect(err.details).toHaveLength(12);
  });
});

describe.skipIf(!fixturesAvailable)("완료 입력과 차감 전기", () => {
  it("FF-21 흐름: 600 + 400 완료 → WT 사급·재고관리 대상 10개 자재만 전기, 젤·테이프는 소요량만(A21)", async () => {
    const w = await worldWithEffectiveV2();
    await addLine(w, { id: "L1", fg: FG, mfr: "M-SEJONG", qty: 1000, due: "2027-01-31" });
    await w.planning.confirmLine("L1", APPROVER);
    const a = await w.planning.registerCompletion("L1", { qty: 600, completedOn: "2027-01-10", sourceKey: "SJ-0110", enteredBy: UPLOADER });
    const b = await w.planning.registerCompletion("L1", { qty: 400, completedOn: "2027-01-12", sourceKey: "SJ-0112", enteredBy: UPLOADER });
    if (a.duplicate || b.duplicate) throw new Error("dup");
    expect(a.postings).toHaveLength(10);
    const q = (p: typeof a.postings, c: string) => p.find((x) => x.materialItemCode === c)?.qty.toString();
    expect([q(a.postings, "OBX-WT-000-JP1"), q(b.postings, "OBX-WT-000-JP1")]).toEqual(["3", "2"]);
    expect([q(a.postings, "IBX-WT-000-01"), q(b.postings, "IBX-WT-000-01")]).toEqual(["40", "27"]);
    expect(a.postings.every((p) => p.warehouseCode === "W-SEJONG" && p.postingDate === "2027-01-10")).toBe(true);
    expect(q(a.postings, "BLK-INC-000-01")).toBeUndefined();
    expect((await w.store.getLine("L1"))).toMatchObject({ status: "COMPLETED", completedQty: 1000 });
    // 재고 스냅숏이 없으니 예상 재고는 음수 → 예외는 열리지만 저장은 됨(ADR-M7-07)
    expect(a.issues.length).toBe(10);
    expect(a.issues.every((i) => i.kind === "NEGATIVE_PROJECTED")).toBe(true);
    expect(b.issues.length).toBe(0); // 이미 열린 예외는 다시 열지 않음
  });

  it("FF-15: 턴키(뉴앤뉴)·고객사 사급만 있는 라인은 전기 0건", async () => {
    const w = await worldWithEffectiveV2();
    for (const [id, fg] of [["N1", FG], ["N2", "GJPDS00401C0"]] as const) {
      await addLine(w, { id, fg, mfr: "M-NEWNNEW", qty: 288, due: "2027-01-31" });
      const snap = await w.planning.confirmLine(id, APPROVER);
      expect(snap.lines.some((l) => l.procurementType === "WT_CONSIGNED")).toBe(false);
      const r = await w.planning.registerCompletion(id, { qty: 288, completedOn: "2027-01-10", sourceKey: `NN-${id}`, enteredBy: UPLOADER });
      expect(r.duplicate ? null : r.postings.length).toBe(0);
    }
    expect(w.store.postingList).toHaveLength(0);
  });

  it("A18·A20: 다이아는 내용물만 턴키, 닥터셀렉트 4P 단상자는 고객사 사급", async () => {
    const w = await worldWithEffectiveV2();
    await addLine(w, { id: "D1", fg: "GJPDS00401C0", mfr: "M-DIA", qty: 144, due: "2027-01-31" });
    const snap = await w.planning.confirmLine("D1", APPROVER);
    const types = Object.fromEntries(snap.lines.map((l) => [l.materialItemCode, l.procurementType]));
    expect(types["SBX-DSP-004-02"]).toBe("CUSTOMER_CONSIGNED");
    expect(snap.lines.filter((l) => l.stage === "CONTENT").every((l) => l.procurementType === "MANUFACTURER_TURNKEY")).toBe(true);
    expect(snap.lines.filter((l) => l.stage !== "CONTENT" && l.materialItemCode !== "SBX-DSP-004-02").every((l) => l.procurementType === "WT_CONSIGNED")).toBe(true);
  });

  it("FF-14: 확정 뒤 새 BOM 버전·새 규칙 세트가 적용돼도 전기량은 확정 때 스냅숏 기준", async () => {
    const w = await worldWithEffectiveV2();
    await addLine(w, { id: "L1", fg: FG, mfr: "M-SEJONG", qty: 1000, due: "2027-01-31" });
    const snap = await w.planning.confirmLine("L1", APPROVER);
    // 새 BOM: 외통 720 → 960
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(readFileSync(V2_PATH) as unknown as ArrayBuffer);
    wb.getWorksheet("BOM_업로드")!.eachRow((r) => { if (String(r.getCell(1).value).trim() === FG && String(r.getCell(6).value).trim() === "WT0001") r.getCell(10).value = 960; });
    const up = await w.bom.upload({ file: new Uint8Array(await wb.xlsx.writeBuffer()), fileName: "v3.xlsx", uploadedBy: UPLOADER });
    await w.bom.approve(up.createdVersionIds[0], APPROVER);
    await w.bom.applyNow(up.createdVersionIds[0], APPROVER);
    // 새 규칙 세트: 세종도 턴키로(가상)
    const sej = w.sets.find((s) => s.id === "RS-SEJONG-1")!;
    sej.supersededAt = w.clock.now();
    w.sets.push({ ...sej, id: "RS-SEJONG-2", versionNo: 2, defaultType: "MANUFACTURER_TURNKEY", effectiveAt: w.clock.now(), supersededAt: null });
    w.clock.advanceDays(1);
    expect((await w.bom.getEffectiveBom(FG, w.clock.now()))?.versionNo).toBe(2);
    const r = await w.planning.registerCompletion("L1", { qty: 1000, completedOn: "2027-01-10", sourceKey: "R1", enteredBy: UPLOADER });
    if (r.duplicate) throw new Error("dup");
    expect(r.postings.find((p) => p.materialItemCode === "WT0001")?.qty.toString()).toBe("3000");
    expect(r.postings).toHaveLength(10);
    expect((await w.store.activeSnapshot("L1"))?.id).toBe(snap.id);
  });

  it("재확정은 완료 전에만, 사유 필수. 이전 스냅숏은 SUPERSEDED", async () => {
    const w = await worldWithEffectiveV2();
    await addLine(w, { id: "L1", fg: FG, mfr: "M-SEJONG", qty: 1000, due: "2027-01-31" });
    const s1 = await w.planning.confirmLine("L1", APPROVER);
    await expect(w.planning.refix("L1", APPROVER, "")).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    const s2 = await w.planning.refix("L1", APPROVER, "BOM v2 반영");
    expect(w.store.snapshots.find((s) => s.id === s1.id)?.status).toBe("SUPERSEDED");
    expect((await w.store.activeSnapshot("L1"))?.id).toBe(s2.id);
    await w.planning.registerCompletion("L1", { qty: 10, completedOn: "2027-01-10", sourceKey: "R1", enteredBy: UPLOADER });
    await expect(w.planning.refix("L1", APPROVER, "다시")).rejects.toMatchObject({ code: "CANNOT_REFIX" });
  });

  it("FF-16: 같은 회신 번호 두 번, 같은 재고 파일 두 번 → 한 번만", async () => {
    const w = await worldWithEffectiveV2();
    await addLine(w, { id: "L1", fg: FG, mfr: "M-SEJONG", qty: 1000, due: "2027-01-31" });
    await w.planning.confirmLine("L1", APPROVER);
    const input = { qty: 600, completedOn: "2027-01-10", sourceKey: "SJ-0110", enteredBy: UPLOADER };
    await w.planning.registerCompletion("L1", input);
    const again = await w.planning.registerCompletion("L1", input);
    expect(again.duplicate).toBe(true);
    expect(w.store.completionList).toHaveLength(1);
    expect(w.store.postingList).toHaveLength(10);
    const file = new TextEncoder().encode("창고,품목,수량\nW-SEJONG,WT0001,5000");
    const rows = [{ warehouseCode: "W-SEJONG", itemCode: "WT0001", qty: dec(5000) }];
    expect((await w.planning.importStockSnapshot(file, rows)).duplicate).toBe(false);
    expect((await w.planning.importStockSnapshot(file, rows)).duplicate).toBe(true);
    expect(w.store.stockList).toHaveLength(1);
  });
});

describe.skipIf(!fixturesAvailable)("ECOUNT 차감 엑셀과 반영 완료(FF-19: 파일로만 연결)", () => {
  it("(전기일, 창고, 품목)으로 묶은 엑셀 → 반영 완료 → 다음 엑셀에는 새 전기만, 역분개는 음수 행", async () => {
    const w = await worldWithEffectiveV2();
    await addLine(w, { id: "L1", fg: FG, mfr: "M-SEJONG", qty: 1000, due: "2027-01-31" });
    await w.planning.confirmLine("L1", APPROVER);
    const first = await w.planning.registerCompletion("L1", { qty: 600, completedOn: "2027-01-10", sourceKey: "A", enteredBy: UPLOADER });
    const batch = (await w.planning.exportDeductions(UPLOADER))!;
    const sheet = (await readWorkbook(batch.file))["차감"];
    expect(sheet.header).toEqual(["일자", "창고코드", "품목코드", "수량", "적요"]);
    expect(sheet.rows).toHaveLength(10);
    expect(sheet.rows.find((r) => r.cells[2] === "OBX-WT-000-JP1")?.cells.slice(0, 4)).toEqual(["2027-01-10", "W-SEJONG", "OBX-WT-000-JP1", "3.000"]);
    expect(String(sheet.rows[0].cells[4])).toBe(`SCM:${batch.id}:1`);
    expect(await w.planning.exportDeductions(UPLOADER)).toBeNull();
    await w.planning.confirmExport(batch.id, UPLOADER);
    expect(w.store.postingList.every((p) => p.status === "CONFIRMED_IN_ECOUNT")).toBe(true);
    if (first.duplicate) throw new Error();
    await w.planning.registerCompletion("L1", { qty: -600, completedOn: "2027-01-11", sourceKey: "A-REV", reversalOfId: first.completion.id, enteredBy: UPLOADER });
    const rev = (await w.planning.exportDeductions(UPLOADER))!;
    const revRows = (await readWorkbook(rev.file))["차감"].rows;
    expect(revRows.find((r) => r.cells[2] === "OBX-WT-000-JP1")?.cells[3]).toBe("-3.000");
  });
});

describe("대조·경고(순수 함수)", () => {
  const now = new Date("2027-01-20T01:00:00Z");
  it("A28 허용치: max(1, 그달 차감량 1%) 이내 자동 통과, 넘거나 실제값 음수면 ECOUNT_MISMATCH", () => {
    expect(tolerance(dec(50)).toString()).toBe("1");
    expect(tolerance(dec(3000)).toString()).toBe("30");
    const issues = reconcileDaily({
      previous: [{ warehouseCode: "W", itemCode: "A", qty: dec(1000) }, { warehouseCode: "W", itemCode: "B", qty: dec(100) }, { warehouseCode: "W", itemCode: "C", qty: dec(5) }],
      receipts: [{ warehouseCode: "W", itemCode: "A", qty: dec(2000) }],
      confirmedPostings: [{ warehouseCode: "W", materialItemCode: "A", qty: dec(3000) }, { warehouseCode: "W", materialItemCode: "C", qty: dec(10) }],
      current: [{ warehouseCode: "W", itemCode: "A", qty: dec(25) }, { warehouseCode: "W", itemCode: "B", qty: dec(90) }, { warehouseCode: "W", itemCode: "C", qty: dec(-5) }],
      monthConsumption: (_w, i) => (i === "A" ? dec(3000) : dec(0)),
      scope: () => true,
      now,
    });
    expect(issues.map((i) => [i.materialItemCode, decStr(i.diff!, 0)])).toEqual([["B", "-10"], ["C", "0"]]);
  });

  it("월 회신 대사, 석 달 연속 같은 방향 실사 차이는 손실률 검토 대상", () => {
    const r = reconcileMonthlyReturn({ returned: [{ warehouseCode: "W", itemCode: "A", qty: dec(90) }], ecount: [{ warehouseCode: "W", itemCode: "A", qty: dec(100) }], monthConsumption: () => dec(0), now });
    expect(r.map((i) => i.kind)).toEqual(["MONTHLY_RETURN_DIFF"]);
    const h = ["2026-10", "2026-11", "2026-12"].map((month) => ({ warehouseCode: "W", itemCode: "A", month, diff: dec(-3), cause: "PHYSICAL_COUNT" }));
    expect(lossRateReviewCandidates(h)).toEqual(["W:A"]);
    expect(() => closeIssue(r[0], "", "U", now)).toThrow();
    expect(closeIssue(r[0], "PHYSICAL_COUNT", "U", now).status).toBe("CLOSED");
  });

  it("FF-22: 월 회신 없는 제조소, 10일 넘은 열린 예외, 하루 넘은 반영 미확인 배치가 승인자 화면에 뜸", () => {
    const alerts = dailyAlerts({
      now,
      issues: [
        { id: "I1", kind: "NEGATIVE_PROJECTED", warehouseCode: "W", materialItemCode: "A", expected: null, actual: null, diff: null, openedAt: new Date("2027-01-08T01:00:00Z"), status: "OPEN" },
        { id: "I2", kind: "NEGATIVE_PROJECTED", warehouseCode: "W", materialItemCode: "B", expected: null, actual: null, diff: null, openedAt: new Date("2027-01-15T01:00:00Z"), status: "OPEN" },
      ],
      exportBatches: [{ id: "B1", createdAt: new Date("2027-01-18T01:00:00Z"), confirmedAt: null }, { id: "B2", createdAt: new Date("2027-01-19T12:00:00Z"), confirmedAt: null }],
      manufacturers: [{ id: "M-SEJONG", name: "세종", consignedStock: true }, { id: "M-DIA", name: "다이아", consignedStock: true }],
      monthlyReturns: [{ manufacturerId: "M-DIA", month: "2026-12" }],
    });
    expect(alerts.map((a) => `${a.kind}:${a.ref}`)).toEqual([
      "EXPORT_UNCONFIRMED_OVER_1_DAY:B1", "ISSUE_OPEN_OVER_10_DAYS:I1", "MISSING_MONTHLY_RETURN:M-SEJONG:2026-12",
    ]);
  });
});

