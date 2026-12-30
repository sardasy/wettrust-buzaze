// excel-io: 엑셀 ↔ 행 객체. DB와 다른 모듈을 모릅니다(FF-06).
import ExcelJS from "exceljs";
import JSZip from "jszip";

export type Cell = string | number | boolean | Date | null;

export interface SheetRow {
  rowNumber: number; // 엑셀 행 번호(1부터, 머리글 포함)
  cells: Cell[]; // 0부터, 머리글 열 순서
}

export interface Sheet {
  name: string;
  header: string[];
  rows: SheetRow[]; // 머리글 다음 행부터, 완전히 빈 행 제외
}

export type SheetMap = Record<string, Sheet>;

function normalizeCell(v: ExcelJS.CellValue): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v.trim() === "" ? null : v;
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (v instanceof Date) return v;
  if (typeof v === "object") {
    if ("richText" in v) return (v.richText as { text: string }[]).map((t) => t.text).join("") || null;
    if ("result" in v) return normalizeCell((v as { result?: ExcelJS.CellValue }).result ?? null);
    if ("text" in v) return String((v as { text: unknown }).text);
    if ("error" in v) return null;
  }
  return String(v);
}

/** 엑셀 파일을 시트별 행 배열로 읽습니다. headerRow는 머리글 행 번호(기본 1). */
export async function readWorkbook(buf: Uint8Array, opts: { headerRow?: Record<string, number>; cellsOnly?: boolean } = {}): Promise<SheetMap> {
  const wb = new ExcelJS.Workbook();
  // Chart-only drawings can have relationships that ExcelJS cannot reconcile. Ledger imports only need cells.
  if (opts.cellsOnly) {
    const zip = await JSZip.loadAsync(buf);
    for (const entry of Object.keys(zip.files)) {
      if (entry.startsWith("xl/drawings/") || entry.startsWith("xl/charts/") ||
        /^xl\/worksheets\/_rels\//.test(entry)) zip.remove(entry);
    }
    buf = await zip.generateAsync({ type: "uint8array" });
  }
  await wb.xlsx.load(buf as unknown as ArrayBuffer, opts.cellsOnly ? {
    ignoreNodes: ["drawing", "legacyDrawing", "picture", "hyperlinks", "tableParts"],
  } : undefined);
  const out: SheetMap = {};
  wb.eachSheet((ws) => {
    const headerRow = opts.headerRow?.[ws.name] ?? 1;
    const hdr = ws.getRow(headerRow);
    const width = Math.max(ws.columnCount, hdr.cellCount);
    const header: string[] = [];
    for (let c = 1; c <= width; c++) {
      const v = normalizeCell(hdr.getCell(c).value);
      header.push(v === null ? "" : String(v).trim());
    }
    while (header.length && header[header.length - 1] === "") header.pop();
    const rows: SheetRow[] = [];
    for (let r = headerRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const cells: Cell[] = [];
      const w = Math.max(width, row.cellCount);
      for (let c = 1; c <= w; c++) cells.push(normalizeCell(row.getCell(c).value));
      if (cells.every((x) => x === null)) continue;
      rows.push({ rowNumber: r, cells });
    }
    out[ws.name] = { name: ws.name, header, rows };
  });
  return out;
}

export interface OutSheet {
  name: string;
  header: string[];
  rows: Cell[][];
}

/** 여러 시트를 가진 엑셀 파일을 만듭니다(오류 보고서, ECOUNT 차감 엑셀 등). */
export async function writeWorkbook(sheets: OutSheet[]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    ws.addRow(s.header);
    ws.getRow(1).font = { bold: true };
    for (const r of s.rows) ws.addRow(r);
  }
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}

/** 올린 시트와 같은 줄 순서로, 줄 끝에 규칙 코드·설명 열을 붙인 오류 보고서. */
export async function writeIssueReport(
  source: Sheet,
  issuesByRow: Map<number, { ruleCode: string; message: string }[]>,
  fileIssues: { ruleCode: string; message: string }[],
): Promise<Uint8Array> {
  const header = [...source.header, "규칙 코드", "설명"];
  const rows = source.rows.map((r) => {
    const iss = issuesByRow.get(r.rowNumber) ?? [];
    const cells = [...r.cells];
    while (cells.length < source.header.length) cells.push(null);
    return [
      ...cells.slice(0, source.header.length),
      iss.map((i) => i.ruleCode).join(", ") || null,
      iss.map((i) => i.message).join(" / ") || null,
    ];
  });
  const sheets: OutSheet[] = [{ name: source.name, header, rows }];
  if (fileIssues.length) {
    sheets.push({ name: "파일 단계", header: ["규칙 코드", "설명"], rows: fileIssues.map((i) => [i.ruleCode, i.message]) });
  }
  return writeWorkbook(sheets);
}
