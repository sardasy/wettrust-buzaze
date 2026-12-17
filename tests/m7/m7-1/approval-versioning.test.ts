// M7-1 승인·버전: FF-02(작성자≠승인자), FF-03(적용 중 하나·대기 하나), FF-01(승인 후 줄 잠금, 메모리 기준), FF-08(월 검토), B06~B08.
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildMonthlyReview, isReviewOverdue } from "../../../src/modules/m7/approval";
import { fixturesAvailable, V2_PATH } from "../support/fixtures";
import { APPROVER, buildWorld, DEPUTY, REVIEWER, UPLOADER, worldWithEffectiveV2 } from "../support/world";

const v2 = () => new Uint8Array(readFileSync(V2_PATH));

/** v2에서 완제품 하나의 첫 소요량을 바꾼 파일(새 버전 내용) */
async function v2WithChange(fgCode: string, newQty: number, effectiveFrom?: string): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(V2_PATH) as unknown as ArrayBuffer);
  const ws = wb.getWorksheet("BOM_업로드")!;
  let done = false;
  ws.eachRow((row, n) => {
    if (n === 1) return;
    if (String(row.getCell(1).value ?? "").trim() !== fgCode) return;
    if (effectiveFrom) row.getCell(13).value = effectiveFrom;
    if (!done && String(row.getCell(5).value) === "1차 용기") {
      row.getCell(10).value = newQty;
      done = true;
    }
  });
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

describe.skipIf(!fixturesAvailable)("FF-02 작성자와 승인자는 다른 사람", () => {
  it("승인자가 아닌 사람은 승인 못 함(기록 안 함), 승인자 본인 업로드는 대리 승인자만", async () => {
    const w = await buildWorld();
    const up = await w.bom.upload({ file: v2(), fileName: "v2.xlsx", uploadedBy: APPROVER });
    const id = up.createdVersionIds[0];
    await expect(w.bom.approve(id, UPLOADER)).rejects.toMatchObject({ code: "NOT_APPROVER" });
    expect(w.approvals.records).toHaveLength(0);
    await expect(w.bom.approve(id, APPROVER)).rejects.toMatchObject({ code: "SELF_APPROVAL" });
    expect(w.approvals.records.map((r) => r.decision)).toEqual(["BLOCKED_SELF"]);
    await w.bom.approve(id, DEPUTY);
    expect(w.approvals.records.at(-1)).toMatchObject({ decision: "APPROVED", decidedBy: DEPUTY, asDeputy: true });
  });

  it("대리 승인자가 없으면 승인자 본인 업로드는 막히고 NO_DEPUTY", async () => {
    const w = await buildWorld();
    w.approvals.assignments[0] = { ...w.approvals.assignments[0], deputyId: null };
    const up = await w.bom.upload({ file: v2(), fileName: "v2.xlsx", uploadedBy: APPROVER });
    await expect(w.bom.approve(up.createdVersionIds[0], APPROVER)).rejects.toMatchObject({ code: "NO_DEPUTY" });
  });

  it("반려·취소는 사유가 있어야 함", async () => {
    const w = await buildWorld();
    const up = await w.bom.upload({ file: v2(), fileName: "v2.xlsx", uploadedBy: UPLOADER });
    await expect(w.bom.reject(up.createdVersionIds[0], APPROVER, " ")).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    await w.bom.reject(up.createdVersionIds[0], APPROVER, "소요량 근거 문서 Rev 확인 필요");
    expect((await w.bom.getBomVersion(up.createdVersionIds[0]))?.status).toBe("REJECTED");
  });
});

describe.skipIf(!fixturesAvailable)("버전 흐름 B06~B08과 FF-03", () => {
  it("같은 내용 재업로드는 버전을 만들지 않음(B06)", async () => {
    const w = await worldWithEffectiveV2();
    const before = w.bomRepo.versions.size;
    const changed = await v2WithChange("MJPI000301C1", 721);
    const up = await w.bom.upload({ file: changed, fileName: "v2-변경.xlsx", uploadedBy: UPLOADER });
    expect(up.plans.filter((p) => p.action === "SKIP_SAME").length).toBe(27);
    expect(up.createdVersionIds.length).toBe(1);
    expect(w.bomRepo.versions.size).toBe(before + 1);
    const nv = await w.bom.getBomVersion(up.createdVersionIds[0]);
    expect(nv).toMatchObject({ finishedItemCode: "MJPI000301C1", versionNo: 2, status: "DRAFT" });
  });

  it("초안이 있으면 새 초안이 이전 초안을 폐기(B08), 승인 대기 중이면 막힘(B07)", async () => {
    const w = await worldWithEffectiveV2();
    const a = await w.bom.upload({ file: await v2WithChange("MJPI000301C1", 721, "2027-01-05"), fileName: "a.xlsx", uploadedBy: UPLOADER });
    const b = await w.bom.upload({ file: await v2WithChange("MJPI000301C1", 722, "2027-01-05"), fileName: "b.xlsx", uploadedBy: UPLOADER });
    expect((await w.bom.getBomVersion(a.createdVersionIds[0]))?.status).toBe("DISCARDED");
    expect(b.plans.find((p) => p.action === "CREATE_DRAFT")?.issues.map((i) => i.ruleCode)).toEqual(["B08"]);
    await w.bom.approve(b.createdVersionIds[0], APPROVER); // 적용일 2027-01-05 → 승인됨(대기)
    expect((await w.bom.getBomVersion(b.createdVersionIds[0]))?.status).toBe("APPROVED");
    const c = await w.bom.upload({ file: await v2WithChange("MJPI000301C1", 723, "2027-01-05"), fileName: "c.xlsx", uploadedBy: UPLOADER });
    expect(c.plans.find((p) => p.fgKey.startsWith("MJPI000301C1"))?.issues.map((i) => i.ruleCode)).toEqual(["B07"]);
  });

  it("적용일이 되면 매일 작업이 적용하고, 완제품마다 적용 중 버전은 하나(FF-03)", async () => {
    const w = await worldWithEffectiveV2();
    const up = await w.bom.upload({ file: await v2WithChange("MJPI000301C1", 721, "2027-01-05"), fileName: "a.xlsx", uploadedBy: UPLOADER });
    await w.bom.approve(up.createdVersionIds[0], APPROVER);
    expect(await w.bom.runDailyActivation()).toEqual([]);
    w.clock.t = new Date("2027-01-04T15:05:00Z"); // KST 1/5 00:05
    expect(await w.bom.runDailyActivation()).toEqual(up.createdVersionIds);
    const all = [...w.bomRepo.versions.values()].filter((v) => v.finishedItemCode === "MJPI000301C1");
    expect(all.filter((v) => v.status === "EFFECTIVE").length).toBe(1);
    expect(all.map((v) => [v.versionNo, v.status])).toEqual([[1, "SUPERSEDED"], [2, "EFFECTIVE"]]);
    // 과거 시점 조회는 그때의 버전
    expect((await w.bom.getEffectiveBom("MJPI000301C1", new Date("2026-12-31T00:00:00Z")))?.versionNo).toBe(1);
    expect((await w.bom.getEffectiveBom("MJPI000301C1", w.clock.now()))?.versionNo).toBe(2);
  });

  it("FF-01(메모리): 승인된 버전의 줄은 바꿀 수 없음", async () => {
    const w = await worldWithEffectiveV2();
    const id = w.upload.createdVersionIds[0];
    expect(() => w.bomRepo.mutateLines(id, (v) => v.lines.pop())).toThrow("locked");
  });
});

describe.skipIf(!fixturesAvailable)("FF-08 모든 승인이 월 검토에 오른다", () => {
  it("지난달 승인 기록 수 = 월 검토 항목 수, 10일 넘기면 경고", async () => {
    const w = await worldWithEffectiveV2();
    const review = buildMonthlyReview("2026-12", w.approvals.records, w.approvals.assignments[0]);
    expect(w.approvals.records.length).toBe(28);
    expect(review.items.length).toBe(w.approvals.records.length);
    expect(review.reviewerId).toBe(REVIEWER);
    expect(isReviewOverdue("2026-12", null, new Date("2027-01-10T14:00:00Z"))).toBe(false); // KST 1/10 23:00
    expect(isReviewOverdue("2026-12", null, new Date("2027-01-10T15:00:00Z"))).toBe(true); // KST 1/11
  });
});
