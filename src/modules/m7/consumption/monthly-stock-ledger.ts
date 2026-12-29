// 월말 재고대조 — 일자별 수불부(제품(포장실) + 제품(창고)) 및 단순 3열 재고표 파싱, EA↔PCS 환산 대조, 4시트 보고서 생성.
// 순수 도메인 모듈: DB 클라이언트를 import하지 않으며, 모든 수량 계산은 Decimal만 사용합니다(FF-23).
import ExcelJS from "exceljs";
import { dec, type Decimal } from "../shared/decimal";
import { writeWorkbook, type Cell, type OutSheet } from "../excel-io";

export type MonthlyReconUnitMode = "PCS" | "EA";

export interface LedgerItemSummary {
  itemCode: string;
  itemName: string;
  packSpec: string | null;
  warehouseQty: Decimal;
  packagingQty: Decimal;
  totalQty: Decimal;
}

export interface LedgerLotRow {
  itemCode: string;
  itemName: string;
  section: "포장실" | "창고";
  lotNo: string;
  expiryDate: string;
  location: string;
  qtyPcs: string;
}

export interface ParsedMonthlyStockWorkbook {
  unitMode: MonthlyReconUnitMode;
  sourceColumns: string[];
  items: Map<string, LedgerItemSummary>;
  lotRows: LedgerLotRow[];
}

export interface MonthlyReconLineResult {
  itemCode: string;
  itemName: string;
  spec: string | null;
  pcsPerPack: number;
  erpEaQty: string;
  ecountQty: string; // unitMode=PCS이면 ERP(PCS), EA이면 ERP(EA)
  warehouseQty: string;
  packagingQty: string;
  mfrQty: string; // unitMode=PCS이면 수불부 합계(PCS), EA이면 제조소 수량(EA)
  diffQty: string; // mfrQty - ecountQty
  status: "MATCH" | "SURPLUS" | "SHORTAGE" | "UNMAPPED";
  causeEstimate: string;
}

function fmtDec(d: Decimal): string {
  return d.toDecimalPlaces(3).toString();
}

function normHeader(v: unknown): string {
  return String(v ?? "").replace(/\s+/g, "").trim().toLowerCase();
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    if ("richText" in (v as Record<string, unknown>)) {
      return ((v as { richText: { text: string }[] }).richText ?? []).map((x) => x.text).join("").trim();
    }
    if ("result" in (v as Record<string, unknown>)) {
      return cellText((v as { result: unknown }).result);
    }
    if ("text" in (v as Record<string, unknown>)) {
      return String((v as { text: unknown }).text).trim();
    }
    if ("error" in (v as Record<string, unknown>)) {
      return "";
    }
    if (v instanceof Date) {
      return v.toISOString().slice(0, 10);
    }
  }
  return String(v).trim();
}

function parseDecimalQty(v: unknown): Decimal | null {
  if (typeof v === "number") return Number.isFinite(v) ? dec(v) : null;
  const raw = cellText(v).replace(/,/g, "").replace(/\*+$/g, "").trim();
  if (!raw || raw === "-" || raw === "—") return dec(0);
  if (!/^-?\d+(\.\d+)?$/.test(raw)) return null;
  return dec(raw);
}

/** 양의 정수 문자열(월/일/팩당입수)을 부동소수 함수 없이 정수로 변환합니다. */
function digitsToInt(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i) - 48;
    if (code < 0 || code > 9) return 0;
    n = n * 10 + code;
  }
  return n;
}

/**
 * 규격·단위/용량·품목명에서 1팩(EA)당 PCS 수량을 추출합니다.
 * 우선순위: ERP 규격명(itemSpec) → 수불부 단위/용량(ledgerPackSpec) → 품목명(itemName).
 * ERP 규격명이 액상/중량/세트 단위(예: "40ml", "100g", "[SET]")를 명시하고 PCS/개입 표기가 없으면 1로 확정합니다.
 */
export function derivePcsPerPack(input: {
  ledgerPackSpec?: string | null;
  itemSpec?: string | null;
  itemName?: string | null;
}): number {
  const pcsPattern = /(\d+)\s*(?:pcs|개입|매입|ea\/box)/i;
  const unitOnlyPattern = /\b\d+(?:\.\d+)?\s*(?:ml|g|kg|l)\b|\[?\bset\b\]?/i;

  if (typeof input.itemSpec === "string" && input.itemSpec.trim().length > 0) {
    const m = input.itemSpec.match(pcsPattern);
    if (m) {
      const n = digitsToInt(m[1]);
      if (n >= 1 && n <= 10000) return n;
    }
    if (unitOnlyPattern.test(input.itemSpec)) {
      return 1;
    }
  }

  const fallbacks = [input.ledgerPackSpec, input.itemName].filter(
    (s): s is string => typeof s === "string" && s.trim().length > 0
  );
  for (const s of fallbacks) {
    const m = s.match(pcsPattern);
    if (m) {
      const n = digitsToInt(m[1]);
      if (n >= 1 && n <= 10000) return n;
    }
  }
  return 1;
}

interface LedgerSheetMatch {
  ws: ExcelJS.Worksheet;
  section: "포장실" | "창고";
  trimmedName: string;
}

function detectLedgerSheets(wb: ExcelJS.Workbook): LedgerSheetMatch[] {
  const out: LedgerSheetMatch[] = [];
  for (const ws of wb.worksheets) {
    const trimmedName = ws.name.trim();
    if (/제품\s*\(\s*포장실\s*\)/.test(trimmedName)) {
      out.push({ ws, section: "포장실", trimmedName });
    } else if (/제품\s*\(\s*창고\s*\)/.test(trimmedName)) {
      out.push({ ws, section: "창고", trimmedName });
    }
  }
  return out;
}

/**
 * 시트의 헤더 행(최대 10행 이내 탐색)에서 targetMonth(1~12)에 해당하는 가장 마지막 `<M>/<D> 재고` 열을 찾습니다.
 * 해당 월 열이 없으면 시트 전체의 가장 마지막 `<M>/<D> 재고` 열로 폴백합니다.
 */
function findLedgerHeaderAndColumns(ws: ExcelJS.Worksheet, targetMonth: number) {
  const maxScanRows = Math.min(ws.rowCount, 10);
  for (let r = 1; r <= maxScanRows; r++) {
    const row = ws.getRow(r);
    const colCount = Math.max(ws.columnCount, row.cellCount);
    let codeCol = -1;
    let nameCol = -1;
    let packCol = -1;
    let lotCol = -1;
    let expiryCol = -1;
    let locationCol = -1;

    const metaScanLimit = Math.min(colCount, 20);
    for (let c = 1; c <= metaScanLimit; c++) {
      const h = normHeader(cellText(row.getCell(c).value));
      if (!h) continue;
      if (codeCol < 0 && /품목코드|품번/.test(h)) codeCol = c;
      else if (nameCol < 0 && /^(품목명|품명|품목)$/.test(h)) nameCol = c;
      else if (packCol < 0 && /단위\/용량|규격/.test(h)) packCol = c;
      else if (lotCol < 0 && /lotno|로트/.test(h)) lotCol = c;
      else if (expiryCol < 0 && /사용기한|유통기한/.test(h)) expiryCol = c;
      else if (locationCol < 0 && /로케이션|위치/.test(h)) locationCol = c;
    }

    if (codeCol < 0) continue;

    let bestMonthMatch: { col: number; day: number; label: string } | null = null;
    let lastAnyMatch: { col: number; label: string } | null = null;

    for (let c = codeCol + 1; c <= colCount; c++) {
      const rawLabel = cellText(row.getCell(c).value);
      if (!rawLabel) continue;
      const compact = rawLabel.replace(/\s+/g, "");
      const m = compact.match(/^0?(\d{1,2})[/.-]0?(\d{1,2})재고$/);
      if (!m) continue;
      const month = digitsToInt(m[1]);
      const day = digitsToInt(m[2]);
      lastAnyMatch = { col: c, label: rawLabel };
      if (month === targetMonth) {
        if (
          !bestMonthMatch ||
          day > bestMonthMatch.day ||
          (day === bestMonthMatch.day && c > bestMonthMatch.col)
        ) {
          bestMonthMatch = { col: c, day, label: rawLabel };
        }
      }
    }

    const picked = bestMonthMatch ?? lastAnyMatch;
    if (!picked) continue;

    return {
      headerRow: r,
      codeCol,
      nameCol,
      packCol,
      lotCol,
      expiryCol,
      locationCol,
      qtyCol: picked.col,
      qtyLabel: picked.label,
    };
  }
  return null;
}

export class MonthlyStockParseError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
  }
}

/**
 * 월말 재고표 워크북을 파싱합니다.
 * - `제품(포장실)` / `제품(창고)` 시트가 있으면 일자별 수불부(PCS) 모드로 파싱하고 LOT 현황까지 추출합니다.
 * - 없으면 기존 단순 3열(품목코드·품명·재고수량, EA) 모드로 하위 호환 파싱합니다.
 */
export async function parseMonthlyStockWorkbook(
  bytes: Uint8Array,
  yearMonth: string
): Promise<ParsedMonthlyStockWorkbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof wb.xlsx.load>[0]);
  if (wb.worksheets.length === 0) {
    throw new MonthlyStockParseError("EMPTY", "시트가 비어 있습니다.");
  }

  const targetMonth = digitsToInt(yearMonth.slice(5, 7));
  const ledgerSheets = detectLedgerSheets(wb);

  if (ledgerSheets.length > 0) {
    const items = new Map<string, LedgerItemSummary>();
    const lotRows: LedgerLotRow[] = [];
    const sourceColumns: string[] = [];

    for (const { ws, section, trimmedName } of ledgerSheets) {
      const cols = findLedgerHeaderAndColumns(ws, targetMonth);
      if (!cols) continue;
      sourceColumns.push(`${trimmedName} ${cols.qtyLabel}`);

      for (let r = cols.headerRow + 1; r <= ws.rowCount; r++) {
        const row = ws.getRow(r);
        const code = cellText(row.getCell(cols.codeCol).value);
        if (!code || /합계|소계|총계/.test(code)) continue;

        const qtyDec = parseDecimalQty(row.getCell(cols.qtyCol).value);
        if (qtyDec === null) continue;

        const name = (cols.nameCol > 0 ? cellText(row.getCell(cols.nameCol).value) : "") || code;
        const packSpec = cols.packCol > 0 ? cellText(row.getCell(cols.packCol).value) || null : null;

        const cur = items.get(code) ?? {
          itemCode: code,
          itemName: name,
          packSpec: null,
          warehouseQty: dec(0),
          packagingQty: dec(0),
          totalQty: dec(0),
        };
        if (section === "창고") cur.warehouseQty = cur.warehouseQty.plus(qtyDec).toDecimalPlaces(3);
        else cur.packagingQty = cur.packagingQty.plus(qtyDec).toDecimalPlaces(3);
        cur.totalQty = cur.warehouseQty.plus(cur.packagingQty).toDecimalPlaces(3);
        if (!cur.packSpec && packSpec) cur.packSpec = packSpec;
        if ((!cur.itemName || cur.itemName === code) && name && name !== code) cur.itemName = name;
        items.set(code, cur);

        if (qtyDec.gt(0)) {
          lotRows.push({
            itemCode: code,
            itemName: cur.itemName || name,
            section,
            lotNo: cols.lotCol > 0 ? cellText(row.getCell(cols.lotCol).value) : "",
            expiryDate: cols.expiryCol > 0 ? cellText(row.getCell(cols.expiryCol).value) : "",
            location: cols.locationCol > 0 ? cellText(row.getCell(cols.locationCol).value) : section,
            qtyPcs: fmtDec(qtyDec),
          });
        }
      }
    }

    if (sourceColumns.length === 0) {
      throw new MonthlyStockParseError(
        "NO_HEADER",
        "일자별 수불부 시트에서 품목코드 및 기준월 재고 열(예: 11/30 재고)을 찾을 수 없습니다."
      );
    }

    lotRows.sort(
      (a, b) =>
        a.itemCode.localeCompare(b.itemCode) ||
        a.section.localeCompare(b.section) ||
        a.lotNo.localeCompare(b.lotNo)
    );

    return { unitMode: "PCS", sourceColumns, items, lotRows };
  }

  // Fallback: 단순 3열 월말 재고표 (기존 포맷 하위 호환)
  const ws = wb.worksheets[0];
  const grid: unknown[][] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    grid.push(Array.isArray(row.values) ? row.values.slice(1) : []);
  });

  const headerIdx = grid.findIndex(
    (r) =>
      r.some((c) => /품목코드|품번/.test(normHeader(c))) &&
      r.some((c) => /재고|수량|현재고|기말/.test(normHeader(c)))
  );
  if (headerIdx < 0) {
    throw new MonthlyStockParseError(
      "NO_HEADER",
      "월말 재고표 헤더(품목코드, 재고수량)를 찾을 수 없습니다."
    );
  }

  const header = grid[headerIdx].map(normHeader);
  const codeCol = header.findIndex((h) => /품목코드|품번/.test(h));
  const nameCol = header.findIndex((h) => /품목명|품명/.test(h));
  const qtyCol = header.findIndex((h) => /기말재고|재고수량|현재고|재고|수량/.test(h));

  const items = new Map<string, LedgerItemSummary>();
  for (let i = headerIdx + 1; i < grid.length; i++) {
    const r = grid[i];
    const code = cellText(r[codeCol]);
    if (!code || /합계|소계|총계/.test(code)) continue;
    const rawQty = cellText(r[qtyCol]).replace(/,/g, "").trim();
    if (!rawQty || !/^-?\d+(\.\d+)?$/.test(rawQty)) continue;
    const qtyDec = dec(rawQty);
    const name = (nameCol >= 0 ? cellText(r[nameCol]) : "") || code;
    const cur = items.get(code);
    const totalQty = (cur?.totalQty ?? dec(0)).plus(qtyDec).toDecimalPlaces(3);
    items.set(code, {
      itemCode: code,
      itemName: cur?.itemName || name,
      packSpec: null,
      warehouseQty: totalQty,
      packagingQty: dec(0),
      totalQty,
    });
  }

  return {
    unitMode: "EA",
    sourceColumns: [`${ws.name.trim()} ${cellText(grid[headerIdx][qtyCol])}`],
    items,
    lotRows: [],
  };
}

function estimateCause(erpQty: Decimal, mfrQty: Decimal, diffQty: Decimal): string {
  if (diffQty.abs().lt("0.0005")) return "";
  if (erpQty.lt(0)) return "ERP 음수재고 (입고 누락 또는 출고 중복 의심)";
  if (erpQty.isZero() && mfrQty.gt(0)) return "ERP 미등록/전표 미입력 의심 (실물만 있음)";
  if (erpQty.gt(0) && mfrQty.isZero()) return "출고 미반영 또는 창고 이동 미입력 의심 (ERP만 있음)";
  if (diffQty.gt(0)) return "실물 과다 (입고 누락·반품 미반영·단위 차이 확인 필요)";
  return "실물 부족 (출고 미반영·불량/샘플 미차감 확인 필요)";
}

/**
 * ECOUNT 스냅숏(EA)과 파싱된 월말 재고표를 대조합니다.
 * - unitMode === "PCS": ERP(EA) × PCS/팩 = ERP(PCS) vs 수불부 합계(PCS)
 * - unitMode === "EA": ERP(EA) vs 제조소 재고(EA)
 */
export function reconcileMonthlyStock(input: {
  parsed: ParsedMonthlyStockWorkbook;
  ecountEaByCode: Map<string, string | number | Decimal>;
  itemMetaByCode: Map<string, { name: string; spec: string | null }>;
}): { lines: MonthlyReconLineResult[] } {
  const { parsed, ecountEaByCode, itemMetaByCode } = input;
  const allCodes = [...new Set([...parsed.items.keys(), ...ecountEaByCode.keys()])].sort();

  const lines: MonthlyReconLineResult[] = allCodes.map((code) => {
    const rawErpEa = ecountEaByCode.get(code);
    const erpEaDec = (rawErpEa !== undefined ? dec(rawErpEa) : dec(0)).toDecimalPlaces(3);
    const ledger = parsed.items.get(code);
    const meta = itemMetaByCode.get(code);

    const pcsPerPack =
      parsed.unitMode === "PCS"
        ? derivePcsPerPack({
            ledgerPackSpec: ledger?.packSpec ?? null,
            itemSpec: meta?.spec ?? null,
            itemName: meta?.name ?? ledger?.itemName ?? null,
          })
        : 1;

    const ecountDec = erpEaDec.mul(pcsPerPack).toDecimalPlaces(3);
    const warehouseDec = (ledger?.warehouseQty ?? dec(0)).toDecimalPlaces(3);
    const packagingDec = (ledger?.packagingQty ?? dec(0)).toDecimalPlaces(3);
    const mfrDec = (ledger?.totalQty ?? dec(0)).toDecimalPlaces(3);
    const diffDec = mfrDec.minus(ecountDec).toDecimalPlaces(3);

    const known = itemMetaByCode.has(code);
    const status: MonthlyReconLineResult["status"] = diffDec.abs().lt("0.0005")
      ? "MATCH"
      : !known
        ? "UNMAPPED"
        : diffDec.gt(0)
          ? "SURPLUS"
          : "SHORTAGE";

    return {
      itemCode: code,
      itemName: meta?.name ?? ledger?.itemName ?? code,
      spec: meta?.spec ?? ledger?.packSpec ?? null,
      pcsPerPack,
      erpEaQty: fmtDec(erpEaDec),
      ecountQty: fmtDec(ecountDec),
      warehouseQty: fmtDec(warehouseDec),
      packagingQty: fmtDec(packagingDec),
      mfrQty: fmtDec(mfrDec),
      diffQty: fmtDec(diffDec),
      status,
      causeEstimate: estimateCause(ecountDec, mfrDec, diffDec),
    };
  });

  return { lines };
}

/**
 * 4개 시트(요약 · 대조표 · 차이목록 · LOT현황)로 구성된 월말 재고감리 결과 보고서(.xlsx)를 생성합니다.
 */
export async function buildMonthlyReconReportWorkbook(input: {
  yearMonth: string;
  manufacturerCode: string;
  warehouseCode: string;
  fileName: string;
  unitMode: MonthlyReconUnitMode;
  sourceColumns: string[];
  lines: MonthlyReconLineResult[];
  lotRows: LedgerLotRow[];
}): Promise<Uint8Array> {
  const unitLabel = input.unitMode === "PCS" ? "PCS" : "EA";
  const matchedCount = input.lines.filter((l) => l.status === "MATCH").length;
  const mismatchLines = input.lines.filter((l) => l.status !== "MATCH");
  const totalDiff = fmtDec(
    input.lines.reduce((sum, l) => sum.plus(dec(l.diffQty)), dec(0))
  );
  const negativeErpCount = input.lines.filter((l) => dec(l.ecountQty).lt(0)).length;

  const summarySheet: OutSheet = {
    name: "요약",
    header: ["항목", "값", "비고"],
    rows: [
      ["기준월", input.yearMonth, ""],
      ["대조 창고 / 제조소", `${input.manufacturerCode} (${input.warehouseCode})`, ""],
      ["수불부 파일", input.fileName, ""],
      [
        "대조 단위 모드",
        unitLabel,
        input.unitMode === "PCS" ? "ERP(EA) × PCS/팩 환산 비교" : "EA 직접 비교",
      ],
      ["수불부 사용 열", input.sourceColumns.join(", ") || "-", ""],
      ["대조 품목 수", input.lines.length, ""],
      ["MATCHED (일치)", matchedCount, ""],
      ["MISMATCH (차이/미매핑)", mismatchLines.length, ""],
      [`차이 합계 (${unitLabel}, 실물-ERP)`, totalDiff, ""],
      ["ERP 음수재고 건수", negativeErpCount, ""],
      ["LOT 현황 행 수", input.lotRows.length, ""],
    ],
  };

  const reconSheet: OutSheet = {
    name: "대조표",
    header:
      input.unitMode === "PCS"
        ? [
            "품목코드",
            "품목명",
            "규격",
            "PCS/팩",
            "ERP(EA)",
            "ERP(PCS)",
            "창고(PCS)",
            "포장실(PCS)",
            "합계(PCS)",
            "실사",
            "차이(PCS)",
            "상태",
            "원인 추정",
          ]
        : [
            "품목코드",
            "품목명",
            "규격",
            "PCS/팩",
            "ERP(EA)",
            "제조소(EA)",
            "차이(EA)",
            "상태",
            "원인 추정",
          ],
    rows: input.lines.map((l): Cell[] => {
      const statusLabel =
        l.status === "MATCH"
          ? "MATCHED"
          : l.status === "UNMAPPED"
            ? "UNMAPPED"
            : "MISMATCH";
      return input.unitMode === "PCS"
        ? [
            l.itemCode,
            l.itemName,
            l.spec ?? "",
            l.pcsPerPack,
            l.erpEaQty,
            l.ecountQty,
            l.warehouseQty,
            l.packagingQty,
            l.mfrQty,
            "",
            l.diffQty,
            statusLabel,
            l.causeEstimate,
          ]
        : [
            l.itemCode,
            l.itemName,
            l.spec ?? "",
            l.pcsPerPack,
            l.ecountQty,
            l.mfrQty,
            l.diffQty,
            statusLabel,
            l.causeEstimate,
          ];
    }),
  };

  const diffSheet: OutSheet = {
    name: "차이목록",
    header: [
      "품목코드",
      "품목명",
      "규격",
      `ERP(${unitLabel})`,
      `수불부(${unitLabel})`,
      `실사(${unitLabel})`,
      `차이(${unitLabel})`,
      "원인 추정",
    ],
    rows: mismatchLines.map((l): Cell[] => [
      l.itemCode,
      l.itemName,
      l.spec ?? "",
      l.ecountQty,
      l.mfrQty,
      "",
      l.diffQty,
      l.causeEstimate,
    ]),
  };

  const lotSheet: OutSheet = {
    name: "LOT현황",
    header: ["품목코드", "품목명", "구분", "Lot no", "유통기한", "위치", "수량(PCS)"],
    rows: input.lotRows.map((r): Cell[] => [
      r.itemCode,
      r.itemName,
      r.section,
      r.lotNo,
      r.expiryDate,
      r.location,
      r.qtyPcs,
    ]),
  };

  return writeWorkbook([summarySheet, reconSheet, diffSheet, lotSheet]);
}
