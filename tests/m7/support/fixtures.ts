// 실데이터 픽스처. 경로는 환경변수로 바꿀 수 있습니다(사용자 저장소에서는 fixtures/ 아래 복사본을 가리키면 됩니다).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readWorkbook, type SheetMap } from "../../../src/modules/m7/excel-io";
import { type Item, MapCatalog, parseEcountItems } from "../../../src/modules/m7/item-master";

const DIR = process.env.M7_FIXTURE_DIR ?? join(process.cwd(), "fixtures", "m7");
export const V2_PATH = process.env.M7_V2_XLSX ?? join(DIR, "WT_일본_BOM_업로드양식_v2_1217.xlsx");
export const DRAFT_PATH = process.env.M7_DRAFT_XLSX ?? join(DIR, "WT_일본_BOM_업로드양식_초안.xlsx");
export const NEW_ITEMS_PATH = process.env.M7_NEW_ITEMS_XLSX ?? join(DIR, "ECOUNT_신규품목등록_일본BOM_1217.xlsx");
/** ECOUNT 품목등록 내보내기(2026-12-11) 텍스트 사본. 사용자 첨부. */
export const ECOUNT_EXPORT_PATH =
  process.env.M7_ECOUNT_EXPORT ?? join(DIR, "Ecount_품목등록_2026-12-11.txt");

export const fixturesAvailable = [V2_PATH, DRAFT_PATH, NEW_ITEMS_PATH, ECOUNT_EXPORT_PATH].every((p) => existsSync(p));

export async function loadSheets(path: string): Promise<{ buf: Uint8Array; sheets: SheetMap }> {
  const buf = new Uint8Array(readFileSync(path));
  return { buf, sheets: await readWorkbook(buf) };
}

/** 탭 구분 텍스트 내보내기 → ECOUNT 품목 */
export function loadEcountExportItems(): Item[] {
  const lines = readFileSync(ECOUNT_EXPORT_PATH, "utf8").split(/\r?\n/);
  const h = lines.findIndex((l) => l.startsWith("품목구분\t"));
  const header = lines[h].split("\t");
  const rows = lines.slice(h + 1).filter((l) => l.trim() !== "").map((l) => l.split("\t").map((x) => (x.trim() === "" ? null : x)));
  const { items, errors } = parseEcountItems(header, rows);
  if (errors.length) throw new Error(errors.join("\n"));
  return items;
}

/** 신규 등록 파일(품목등록 시트) → ECOUNT에 등록됐다고 가정한 품목, 구분변경 목록 */
export async function loadNewItems(): Promise<{ items: Item[]; categoryChanges: { code: string; to: string }[] }> {
  const { sheets } = await loadSheets(NEW_ITEMS_PATH);
  const reg = sheets["품목등록"];
  const { items, errors } = parseEcountItems(reg.header, reg.rows.map((r) => r.cells));
  if (errors.length) throw new Error(errors.join("\n"));
  const ch = sheets["구분변경"];
  const categoryChanges = ch.rows
    .filter((r) => r.cells[0])
    .map((r) => ({ code: String(r.cells[0]).trim(), to: String(r.cells[3]).trim() }));
  return { items, categoryChanges };
}

/** 사용자가 ECOUNT에 새 품목 45개를 등록하고 구분 2개를 바꾼 뒤의 품목 마스터(가정). */
export async function catalogAfterRegistration(opts: { applyCategoryChanges?: boolean } = {}): Promise<MapCatalog> {
  const base = loadEcountExportItems();
  const { items, categoryChanges } = await loadNewItems();
  const byCode = new Map(base.map((i) => [i.ecountCode, i]));
  for (const it of items) byCode.set(it.ecountCode, it);
  if (opts.applyCategoryChanges !== false) {
    for (const c of categoryChanges) {
      const it = byCode.get(c.code);
      if (it && c.to === "제품") byCode.set(c.code, { ...it, kind: "FINISHED", category: "제품" });
    }
  }
  return new MapCatalog([...byCode.values()]);
}
