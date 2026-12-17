// M7-1 업로드 검증: 실데이터 골든(FF-05), 순수·빠름(FF-09), 같은 파일 재업로드(FF-04), v2 양식 결과 기록.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { summarize, validateUpload } from "../../../src/modules/m7/bom/validate";
import { LINE_NO_PATTERN } from "../../../src/modules/m7/bom/template";
import { MapCatalog } from "../../../src/modules/m7/item-master";
import { readWorkbook } from "../../../src/modules/m7/excel-io";
import { stableStringify } from "../../../src/modules/m7/shared/hash";
import { catalogAfterRegistration, DRAFT_PATH, fixturesAvailable, loadEcountExportItems, loadSheets, V2_PATH } from "../support/fixtures";
import { buildWorld, UPLOADER } from "../support/world";

const TODAY = "2026-12-17";

describe.skipIf(!fixturesAvailable)("FF-05 골든: 초안 양식(설계 문서 기준값)", () => {
  it("품목 마스터가 비어 있으면 파일 통과, F05 64건, 29개 모두 막힘, R01 168줄, R03 279줄, R05 21줄", async () => {
    const { sheets } = await loadSheets(DRAFT_PATH);
    const s = summarize(validateUpload(sheets, new MapCatalog([]), TODAY));
    expect(s.fileRejected).toBe(false);
    expect(s.fgTotal).toBe(29);
    expect(s.fgBlocked).toBe(29);
    expect(s.byRule.F05?.issues).toBe(64);
    expect(s.byRule.R01?.rows).toBe(168);
    expect(s.byRule.R03?.rows).toBe(279);
    expect(s.byRule.R05?.rows).toBe(21);
  });
});

describe.skipIf(!fixturesAvailable)("v2 양식(실데이터)", () => {
  it("신규 45개 등록·구분 변경 2개 반영 후: 29개 중 28개 통과, 1개(인클리어 프리미엄 5P)는 라인 No. 중복으로 막힘", async () => {
    const { sheets } = await loadSheets(V2_PATH);
    const v = validateUpload(sheets, await catalogAfterRegistration(), TODAY);
    const s = summarize(v);
    expect(s.fileRejected).toBe(false);
    expect([s.fgTotal, s.fgPass, s.fgBlocked]).toEqual([29, 28, 1]);
    const blocked = v.fgs.find((f) => f.status === "BLOCKED")!;
    expect(blocked.fgCode).toBe("MJPIP00501C0");
    expect(blocked.issues.filter((i) => i.severity === "ERROR").map((i) => i.ruleCode)).toEqual(["B03"]);
    // 막는 규칙은 B03 하나뿐
    const errorCodes = new Set(v.fgs.flatMap((f) => f.issues).filter((i) => i.severity === "ERROR").map((i) => i.ruleCode));
    expect([...errorCodes]).toEqual(["B03"]);
  });

  it("구분 변경 2개를 ECOUNT에 반영하지 않으면 R02(완제품이 [제품]이 아님)로 2개가 더 막힘", async () => {
    const { sheets } = await loadSheets(V2_PATH);
    const s = summarize(validateUpload(sheets, await catalogAfterRegistration({ applyCategoryChanges: false }), TODAY));
    expect(s.byRule.R02?.fgs).toBe(2);
    expect(s.fgBlocked).toBe(3);
  });

  it("A30: 하이픈·더하기 라인 No. 58줄이 넓힌 R13을 통과", async () => {
    const { sheets } = await loadSheets(V2_PATH);
    const lineNos = sheets["BOM_업로드"].rows.map((r) => String(r.cells[3] ?? "").trim()).filter((x) => /[-+]/.test(x));
    expect(lineNos.length).toBe(58);
    expect(lineNos.every((x) => LINE_NO_PATTERN.test(x))).toBe(true);
    expect(LINE_NO_PATTERN.test("3-")).toBe(false);
    expect(LINE_NO_PATTERN.test("a1")).toBe(false);
  });
});

describe.skipIf(!fixturesAvailable)("FF-09 검증은 순수하고 빠르다", () => {
  it("같은 입력이면 같은 결과, v2(305줄) 파싱+검증 3초 이내", async () => {
    const buf = new Uint8Array(readFileSync(V2_PATH));
    const catalog = await catalogAfterRegistration();
    const t0 = performance.now();
    const a = validateUpload(await readWorkbook(buf), catalog, TODAY);
    const ms = performance.now() - t0;
    const b = validateUpload(await readWorkbook(buf), catalog, TODAY);
    expect(stableStringify(a)).toBe(stableStringify(b));
    expect(ms).toBeLessThan(3000);
  });
});

describe.skipIf(!fixturesAvailable)("FF-04 같은 파일을 두 번 올려도 결과가 같다", () => {
  it("같은 배치를 돌려주고 새 버전이 생기지 않음", async () => {
    const w = await buildWorld();
    const file = new Uint8Array(readFileSync(V2_PATH));
    const first = await w.bom.upload({ file, fileName: "v2.xlsx", uploadedBy: UPLOADER });
    const count = w.bomRepo.versions.size;
    const second = await w.bom.upload({ file, fileName: "v2-다시.xlsx", uploadedBy: UPLOADER });
    expect(first.reused).toBe(false);
    expect(first.status).toBe("PARTIAL");
    expect(first.createdVersionIds.length).toBe(28);
    expect(second.reused).toBe(true);
    expect(second.batchId).toBe(first.batchId);
    expect(w.bomRepo.versions.size).toBe(count);
  });

  it("오류 보고서는 원본 줄 순서를 지키고 규칙 코드 열을 붙인다", async () => {
    const w = await buildWorld();
    const up = await w.bom.upload({ file: new Uint8Array(readFileSync(V2_PATH)), fileName: "v2.xlsx", uploadedBy: UPLOADER });
    const rep = await readWorkbook(await w.bom.issueReport(up.batchId));
    const sh = rep["BOM_업로드"];
    expect(sh.header.slice(-2)).toEqual(["규칙 코드", "설명"]);
    const nums = sh.rows.map((r) => r.rowNumber);
    expect(nums).toEqual([...nums].sort((a, b) => a - b));
    const b03 = sh.rows.filter((r) => String(r.cells[16] ?? "").includes("B03"));
    expect(b03.length).toBeGreaterThan(0);
  });
});

describe.skipIf(!fixturesAvailable)("ECOUNT 내보내기 품목만 있을 때(신규 등록 전)", () => {
  it("초안 양식: R01·R03·R05는 그대로, 완제품 R02는 2개", async () => {
    const { sheets } = await loadSheets(DRAFT_PATH);
    const s = summarize(validateUpload(sheets, new MapCatalog(loadEcountExportItems()), TODAY));
    expect(s.byRule.R03?.rows).toBe(279);
    expect(s.byRule.R02?.fgs).toBe(2);
  });
});
