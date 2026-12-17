// 업로드 검증(파일 F·줄 R·완제품 B01~B05). 순수 함수: 같은 시트·같은 품목 마스터·같은 날짜면 같은 결과(FF-09).
import { Decimal, dec, decStr } from "../shared/decimal";
import { sha256, stableStringify } from "../shared/hash";
import type { Cell, SheetMap, SheetRow } from "../excel-io";
import { type ItemCatalog, normCode, normUnit, sameUnit } from "../item-master";
import {
  ALLOWED_UNITS, BOM_HEADER, COL, INTEGER_UNITS, LINE_NO_PATTERN, LOSS_RATE_MAX, MATERIAL_HEADER_REQUIRED, MAX_DATA_ROWS,
  type PackagingStage, SHEET_BOM, SHEET_CHECK, SHEET_MATERIALS, STAGE_BY_LABEL,
} from "./template";

export type Severity = "ERROR" | "WARNING" | "INFO";

export interface Issue {
  ruleCode: string;
  severity: Severity;
  message: string;
  rowNumber?: number;
  fgKey?: string;
}

export interface NormalizedLine {
  rowNumber: number;
  lineNo: string;
  stage: PackagingStage;
  materialCode: string;
  materialName: string;
  qtyPerBase: Decimal;
  unit: string;
  lossRatePct: Decimal;
  note: string | null;
  sourceRef: string | null;
}

export interface FgResult {
  fgKey: string;
  fgCode: string | null;
  fgName: string | null;
  baseQty: number | null;
  sourceDoc: string | null;
  effectiveFrom: string | null; // YYYY-MM-DD(KST), null = 승인 후 수동 적용
  lines: NormalizedLine[];
  rowNumbers: number[];
  issues: Issue[];
  status: "PASS" | "BLOCKED";
  contentHash: string | null;
}

export interface ValidationResult {
  fileIssues: Issue[];
  fileRejected: boolean;
  fgs: FgResult[];
  rowIssues: Issue[]; // 줄 단계 이슈 전부(보고서용)
  stagingRows: StagingRow[];
}

export interface StagingRow {
  sheet: string;
  rowNumber: number;
  raw: Cell[];
  fgCode: string | null;
  fgName: string | null;
  lineNo: string | null;
  stage: PackagingStage | null;
  materialCode: string | null;
  qty: string | null;
  unit: string | null;
}

const s = (v: Cell | undefined): string | null => {
  if (v === null || v === undefined) return null;
  const t = (v instanceof Date ? v.toISOString() : String(v)).trim();
  return t === "" ? null : t;
};

function parseDecimal(v: Cell | undefined): Decimal | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return dec(v);
  if (typeof v === "string") {
    const t = v.replace(/,/g, "").trim();
    if (/^-?\d+(\.\d+)?$/.test(t)) return dec(t);
  }
  return null;
}

function parseDate(v: Cell | undefined): string | null | "INVALID" {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const t = String(v).trim().replace(/[./]/g, "-");
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (!m) return "INVALID";
  const ymd = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  return Number.isNaN(Date.parse(`${ymd}T00:00:00Z`)) ? "INVALID" : ymd;
}

function materialKey(stage: string | null, name: string | null, spec: string | null, size: string | null, unit: string | null) {
  return [stage, name, spec, size, unit].map((x) => x ?? "").join("\u0001");
}

export function contentHashOf(baseQty: number, lines: NormalizedLine[]): string {
  const sorted = [...lines]
    .map((l) => [l.lineNo, l.stage, l.materialCode, decStr(l.qtyPerBase), l.unit, decStr(l.lossRatePct, 2)])
    .sort((a, b) => (a[0] + "|" + a[2]).localeCompare(b[0] + "|" + b[2]));
  return sha256(stableStringify({ baseQty, lines: sorted }));
}

export function validateUpload(sheets: SheetMap, catalog: ItemCatalog, todayKst: string): ValidationResult {
  const fileIssues: Issue[] = [];
  const bom = sheets[SHEET_BOM];
  const mat = sheets[SHEET_MATERIALS];
  if (!bom || !mat) {
    fileIssues.push({ ruleCode: "F01", severity: "ERROR", message: `${SHEET_BOM}·${SHEET_MATERIALS} 시트가 있어야 합니다` });
  }
  if (bom) {
    const head = bom.header.slice(0, BOM_HEADER.length);
    if (head.length !== BOM_HEADER.length || head.some((h, i) => h !== BOM_HEADER[i])) {
      fileIssues.push({ ruleCode: "F02", severity: "ERROR", message: `${SHEET_BOM} 머리글 16개가 양식과 이름·순서까지 같아야 합니다` });
    }
    if (bom.rows.length > MAX_DATA_ROWS) {
      fileIssues.push({ ruleCode: "F03", severity: "ERROR", message: `데이터 줄이 ${bom.rows.length}줄입니다(최대 ${MAX_DATA_ROWS})` });
    }
  }
  if (mat && MATERIAL_HEADER_REQUIRED.some((h) => !mat.header.includes(h))) {
    fileIssues.push({ ruleCode: "F02", severity: "ERROR", message: `${SHEET_MATERIALS} 머리글에 ${MATERIAL_HEADER_REQUIRED.join("·")}가 있어야 합니다` });
  }
  const check = sheets[SHEET_CHECK];
  if (check && check.rows.length > 0) {
    // 설계 골든은 '확인필요' 줄마다 경고 1건(F05 64건)으로 셉니다.
    for (const r of check.rows) {
      fileIssues.push({ ruleCode: "F05", severity: "WARNING", message: `${SHEET_CHECK} 시트 ${r.rowNumber}행이 아직 남아 있습니다` });
    }
  }
  const fileRejected = fileIssues.some((i) => i.severity === "ERROR");
  if (fileRejected || !bom || !mat) return { fileIssues, fileRejected: true, fgs: [], rowIssues: [], stagingRows: [] };

  // 자재목록: 포장 단계·자재명·사양·규격·단위 → 품번
  const mi = Object.fromEntries(MATERIAL_HEADER_REQUIRED.map((h) => [h, mat.header.indexOf(h)]));
  const matLookup = new Map<string, string | null>();
  for (const r of mat.rows) {
    const code = normCode(r.cells[mi["자재 품번"]]);
    if (!code) continue;
    const k = materialKey(s(r.cells[mi["포장 단계"]]), s(r.cells[mi["자재명"]]), s(r.cells[mi["사양"]]), s(r.cells[mi["규격"]]), s(r.cells[mi["단위"]]));
    const prev = matLookup.get(k);
    matLookup.set(k, prev === undefined || prev === code ? code : null); // 같은 키에 품번이 둘이면 찾지 못한 것으로
  }

  const rowIssues: Issue[] = [];
  const stagingRows: StagingRow[] = [];
  const groups = new Map<string, { rows: SheetRow[]; lines: NormalizedLine[]; rowIssues: Issue[] }>();

  for (const r of bom.rows) {
    const c = r.cells;
    const fgCode = normCode(c[COL["완제품 품번"]]);
    const fgName = s(c[COL["완제품(규격)"]]);
    const fgKey = fgCode ?? fgName ?? "(완제품 없음)";
    const g = groups.get(fgKey) ?? { rows: [], lines: [], rowIssues: [] };
    groups.set(fgKey, g);
    g.rows.push(r);
    const add = (ruleCode: string, severity: Severity, message: string) => {
      const iss = { ruleCode, severity, message, rowNumber: r.rowNumber, fgKey };
      rowIssues.push(iss);
      g.rowIssues.push(iss);
    };

    // R01·R02 완제품
    if (!fgCode) add("R01", "ERROR", "완제품 품번이 비어 있습니다");
    else {
      const fg = catalog.get(fgCode);
      if (!fg) add("R02", "ERROR", `완제품 품번 ${fgCode}이 품목 마스터에 없습니다`);
      else if (fg.kind !== "FINISHED") add("R02", "ERROR", `${fgCode}은 완제품([제품])이 아닙니다(ECOUNT 구분: ${fg.category})`);
      else if (!fg.active) add("R02", "ERROR", `완제품 ${fgCode}이 비활성입니다`);
    }

    // R09 포장 단계
    const stageLabel = s(c[COL["포장 단계"]]);
    const stage = stageLabel ? STAGE_BY_LABEL[stageLabel] ?? null : null;
    if (!stage) add("R09", "ERROR", `포장 단계 '${stageLabel ?? ""}'는 허용 값이 아닙니다`);

    // R07 단위
    const unitRaw = s(c[COL["단위"]]);
    const unit = unitRaw && (ALLOWED_UNITS as readonly string[]).includes(unitRaw) ? unitRaw : null;
    if (!unit) add("R07", "ERROR", `단위 '${unitRaw ?? ""}'는 EA·매·SET·g·mL·m 중 하나여야 합니다`);

    // R03·R04 자재 품번
    let materialCode = normCode(c[COL["자재 품번"]]);
    if (!materialCode) {
      const found = matLookup.get(materialKey(stageLabel, s(c[COL["자재명"]]), s(c[COL["사양"]]), s(c[COL["규격"]]), unitRaw));
      if (found) materialCode = found;
      else add("R03", "ERROR", "자재 품번이 비어 있고 자재목록 시트에서도 찾지 못했습니다");
    }
    if (materialCode) {
      const m = catalog.get(materialCode);
      if (!m || !m.active) add("R04", "ERROR", `자재 품번 ${materialCode}이 품목 마스터에 없거나 비활성입니다`);
      else if (unit && m.stockUnit && !sameUnit(unit, m.stockUnit) && !catalog.conversion(materialCode, unit)?.verifiedBy) {
        // R08: 설계 표는 오류, ECOUNT 절은 경고. 경고로 두고 MRP 확정에서 막습니다(FF-17). 구현 변경 I-3.
        add("R08", "WARNING", `단위 ${unit}가 재고 단위 ${m.stockUnit}와 다르고 확인된 환산이 없습니다(MRP 확정 전 필요)`);
      }
    }

    // R05·R06 소요량
    const qty = parseDecimal(c[COL["소요량(기준수량당)"]]);
    if (!qty || qty.lte(0)) add("R05", "ERROR", "소요량이 비어 있거나 0 이하이거나 숫자가 아닙니다");
    else if (unit && INTEGER_UNITS.has(unit) && !qty.isInteger()) add("R06", "ERROR", `${unit} 단위 소요량은 정수여야 합니다(${qty.toString()})`);

    // R10·R11 손실률
    const lossCell = c[COL["손실률(%)"]];
    let loss = dec(0);
    if (lossCell === null || lossCell === undefined) {
      if (stage === "CONTENT") add("R11", "WARNING", "내용물 줄의 손실률이 비어 있어 0%로 저장합니다");
    } else {
      const l = parseDecimal(lossCell);
      if (!l || l.lt(0) || l.gt(LOSS_RATE_MAX)) add("R10", "ERROR", `손실률은 0~${LOSS_RATE_MAX}% 사이여야 합니다`);
      else loss = l;
    }

    // R12 근거 문서
    if (!s(c[COL["근거 문서/Rev"]])) add("R12", "ERROR", "근거 문서/Rev가 비어 있습니다");

    // R13 라인 No.
    const lineNo = s(c[COL["라인 No."]]);
    if (!lineNo || !LINE_NO_PATTERN.test(lineNo)) add("R13", "ERROR", `라인 No. '${lineNo ?? ""}' 형식이 맞지 않습니다`);

    // R14 적용 시작일
    const eff = parseDate(c[COL["적용 시작일"]]);
    if (eff === "INVALID") add("R14", "ERROR", "적용 시작일이 날짜가 아닙니다");
    else if (eff && eff < todayKst) add("R14", "WARNING", "적용 시작일이 오늘 이전이라 승인 즉시 적용합니다");

    // R15 덧붙인 열
    const extra = c.slice(BOM_HEADER.length).some((x) => x !== null);
    if (extra) add("R15", "WARNING", "양식 밖 열(조달구분·제조사·단가 등)의 값은 무시합니다. 공급 규칙(M7-2)에 넣어 주세요");

    stagingRows.push({
      sheet: SHEET_BOM, rowNumber: r.rowNumber, raw: c, fgCode, fgName, lineNo, stage,
      materialCode, qty: qty ? qty.toString() : null, unit: unitRaw,
    });

    if (stage && unit && materialCode && qty && qty.gt(0) && lineNo) {
      g.lines.push({
        rowNumber: r.rowNumber, lineNo, stage, materialCode, materialName: s(c[COL["자재명"]]) ?? "",
        qtyPerBase: qty, unit, lossRatePct: loss, note: s(c[COL["비고"]]), sourceRef: s(c[COL["원본 위치"]]),
      });
    }
  }

  const fgs: FgResult[] = [];
  for (const [fgKey, g] of groups) {
    const issues: Issue[] = [...g.rowIssues];
    const addFg = (ruleCode: string, severity: Severity, message: string, rowNumber?: number) =>
      issues.push({ ruleCode, severity, message, fgKey, rowNumber });
    const first = g.rows[0].cells;

    // B01 기준수량
    const bases = new Set(g.rows.map((r) => String(r.cells[COL["기준수량(카톤당 포장)"]] ?? "")));
    const base0 = parseDecimal(first[COL["기준수량(카톤당 포장)"]]);
    let baseQty: number | null = null;
    if (bases.size !== 1 || !base0 || !base0.isInteger() || base0.lte(0)) addFg("B01", "ERROR", "기준수량은 0보다 큰 정수이고 모든 줄에서 같아야 합니다");
    else baseQty = base0.toNumber();

    // B02·B03 중복
    const dupCheck = (code: string, keyOf: (l: NormalizedLine) => string, label: string) => {
      const seen = new Map<string, number>();
      for (const l of g.lines) {
        const k = keyOf(l);
        if (seen.has(k)) addFg(code, "ERROR", `${label} '${k}'가 두 줄 이상입니다(행 ${seen.get(k)}, ${l.rowNumber})`, l.rowNumber);
        else seen.set(k, l.rowNumber);
      }
    };
    dupCheck("B02", (l) => l.materialCode, "자재 품번");
    dupCheck("B03", (l) => l.lineNo, "라인 No.");

    // B04 근거 문서·적용일 일관성
    const docs = new Set(g.rows.map((r) => s(r.cells[COL["근거 문서/Rev"]]) ?? ""));
    const effs = new Set(g.rows.map((r) => String(parseDate(r.cells[COL["적용 시작일"]]) ?? "")));
    if (docs.size > 1 || effs.size > 1) addFg("B04", "ERROR", "근거 문서/Rev·적용 시작일이 완제품 안에서 서로 다릅니다");

    // B05 이름 차이(경고)
    const fgCode = normCode(first[COL["완제품 품번"]]);
    const fgName = s(first[COL["완제품(규격)"]]);
    const master = fgCode ? catalog.get(fgCode) : undefined;
    if (master && fgName && master.name !== fgName) addFg("B05", "WARNING", `완제품명이 품목 마스터('${master.name}')와 다릅니다`);

    const blocked = issues.some((i) => i.severity === "ERROR");
    const effRaw = parseDate(first[COL["적용 시작일"]]);
    fgs.push({
      fgKey, fgCode, fgName, baseQty,
      sourceDoc: s(first[COL["근거 문서/Rev"]]),
      effectiveFrom: effRaw === "INVALID" ? null : effRaw,
      lines: g.lines, rowNumbers: g.rows.map((r) => r.rowNumber), issues,
      status: blocked ? "BLOCKED" : "PASS",
      contentHash: !blocked && baseQty !== null ? contentHashOf(baseQty, g.lines) : null,
    });
  }

  return { fileIssues, fileRejected: false, fgs, rowIssues, stagingRows };
}

/** 규칙 코드별 건수(골든 테스트·화면 요약). 줄 수는 같은 규칙이 한 줄에 여러 번이어도 1로 셉니다. */
export function summarize(v: ValidationResult) {
  const byRule: Record<string, { issues: number; rows: number; fgs: number }> = {};
  const all = [...v.fileIssues, ...v.fgs.flatMap((f) => f.issues)];
  for (const i of all) {
    const e = (byRule[i.ruleCode] ??= { issues: 0, rows: 0, fgs: 0 });
    e.issues++;
  }
  for (const code of Object.keys(byRule)) {
    const rows = new Set(all.filter((i) => i.ruleCode === code && i.rowNumber).map((i) => i.rowNumber));
    const fgs = new Set(all.filter((i) => i.ruleCode === code && i.fgKey).map((i) => i.fgKey));
    byRule[code].rows = rows.size;
    byRule[code].fgs = fgs.size;
  }
  return {
    fileRejected: v.fileRejected,
    fgTotal: v.fgs.length,
    fgPass: v.fgs.filter((f) => f.status === "PASS").length,
    fgBlocked: v.fgs.filter((f) => f.status === "BLOCKED").length,
    byRule,
  };
}
