import { getDocumentProxy } from "unpdf";

export interface PoCatalogItem {
  ecountCode: string;
  name: string;
  spec: string | null;
  kind: string;
}

export interface PdfCell {
  text: string;
  x: number;
  xEnd: number;
  xCenter: number;
  y: number;
}

export interface PdfRow {
  page?: number;
  y: number;
  cells: PdfCell[];
}

export interface ParsedPoLine {
  lineNo: number;
  rawName: string;
  spec: string;
  pcs: number | null;
  /** Unit-box EA quantity ONLY. Never silently substituted with PCS. Null/0 means manual review required. */
  ea: number | null;
  orderQty: number;
  ct: number | null;
  needsQtyReview: boolean;
  qtyWarning: string | null;
  finishedItemCode: string;
  finishedItemName: string;
  finishedItemSpec: string;
  matched: boolean;
  matchReason: string;
}

export interface ParsedPoPdf {
  orderNo: string;
  customerName: string;
  businessNo: string;
  orderDate: string;
  dueDate: string;
  dueDateRaw: string;
  dueDateExpressions: string[];
  hasSplitDelivery: boolean;
  hasMonthOnlyDue: boolean;
  deliveryLocation: string;
  note: string;
  warnings: string[];
  partialParseBlocked: boolean;
  ocrUsed?: boolean;
  ocrModel?: string;
  lines: ParsedPoLine[];
  rawRows: string[][];
}

function isValidCalendarDate(y: number, mo: number, d: number): boolean {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

export function parseKoreanDate(text: string): string {
  // Matches "2023년 12 월 12 일", "2024. 02. 06", "2024-02-06", "2024/02/06"
  const m = text.match(/(\d{4})\s*[년.\-/]\s*(\d{1,2})\s*[월.\-/]\s*(\d{1,2})/);
  if (!m) return "";
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!isValidCalendarDate(y, mo, d)) return "";
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function parseIntCell(text: string | undefined): number | null {
  if (!text) return null;
  const cleaned = text.replace(/[,\s]/g, "");
  if (!/^\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isSafeInteger(n) ? n : null;
}

function extractPackCount(spec: string | null | undefined): number | null {
  if (!spec) return null;
  const m = spec.match(/(\d+)\s*(?:pcs|p\b|개입|입)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/인클리어/g, "inclear")
    .replace(/웨트러스트/g, "wettrust")
    .replace(/레인보우/g, "rainbow")
    .replace(/프로/g, "pro")
    .replace(/골드/g, "gold")
    .replace(/[^a-z0-9가-힣]+/g, " ")
    .trim();
}

function normalizeSpec(s: string | null | undefined): string {
  if (!s) return "";
  const m = s.match(/(\d+)\s*(?:pcs|p\b|개입|입)/i);
  if (m) return `${m[1]}pcs`;
  return s.toLowerCase().replace(/\s+/g, "").trim();
}

export function matchPoCatalogItem(
  rawName: string,
  spec: string,
  catalog: PoCatalogItem[],
  preferDomestic: boolean
): { item: PoCatalogItem | null; reason: string } {
  const normName = normalizeName(rawName);
  const normSpec = normalizeSpec(spec);
  const nameTokens = normName.split(" ").filter(Boolean);

  const candidates: Array<{ item: PoCatalogItem; score: number; reason: string }> = [];

  for (const item of catalog) {
    if (item.kind !== "FINISHED") continue;
    const itemNormName = normalizeName(item.name);
    const itemNormSpec = normalizeSpec(item.spec);

    let score = 0;
    const reasons: string[] = [];

    if (itemNormName === normName) {
      score += 50;
      reasons.push("품명 정확 일치");
    } else if (nameTokens.length > 0 && nameTokens.every((t) => itemNormName.includes(t))) {
      score += 35;
      reasons.push("품명 키워드 일치");
    } else {
      continue;
    }

    if (normSpec) {
      if (!itemNormSpec) {
        // PDF specifies a pack size (e.g. 6pcs) but catalog item has no spec -> cannot safely auto-match
        continue;
      }
      if (itemNormSpec === normSpec) {
        score += 40;
        reasons.push(`규격(${normSpec}) 일치`);
      } else {
        // Spec explicitly mismatches (e.g. 6pcs vs 12pcs) -> skip
        continue;
      }
    }

    if (preferDomestic && /^[MG]KR/i.test(item.ecountCode)) {
      score += 10;
      reasons.push("국내 품번 우선");
    }

    candidates.push({ item, score, reason: reasons.join(" · ") });
  }

  if (candidates.length === 0) {
    return { item: null, reason: "미매칭 (수동 선택 필요)" };
  }

  candidates.sort((a, b) => b.score - a.score);
  const top = candidates[0];
  const tied = candidates.filter((c) => c.score === top.score);
  if (tied.length > 1) {
    const codes = tied.map((c) => c.item.ecountCode).join(", ");
    return { item: null, reason: `복수 후보 동점(${codes}) — 수동 선택 필요` };
  }

  return { item: top.item, reason: top.reason };
}

export async function extractPdfLayout(bytes: Uint8Array): Promise<PdfRow[]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const allRows: PdfRow[] = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const items: PdfCell[] = [];

    for (const raw of tc.items) {
      if (raw && typeof raw === "object" && "str" in raw && "transform" in raw) {
        const str = String((raw as { str: string }).str).trim();
        const tf = (raw as { transform: number[] }).transform;
        const width =
          "width" in raw && typeof (raw as { width: unknown }).width === "number"
            ? (raw as { width: number }).width
            : 0;
        if (str && Array.isArray(tf) && tf.length >= 6) {
          const x = Math.round(tf[4]);
          const w = Math.max(0, Math.round(width));
          const xEnd = x + w;
          const xCenter = x + w / 2;
          const y = Math.round(tf[5]);
          items.push({ text: str, x, xEnd, xCenter, y });
        }
      }
    }

    items.sort((a, b) => (Math.abs(b.y - a.y) > 5 ? b.y - a.y : a.x - b.x));

    const pageRows: PdfRow[] = [];
    for (const it of items) {
      const last = pageRows[pageRows.length - 1];
      if (last && Math.abs(last.y - it.y) <= 5) {
        last.cells.push(it);
      } else {
        pageRows.push({ y: it.y, cells: [it] });
      }
    }

    for (const row of pageRows) {
      row.cells.sort((a, b) => a.x - b.x);
      allRows.push({ page: p, y: row.y, cells: row.cells });
    }
  }

  return allRows;
}

export async function extractPdfRows(bytes: Uint8Array): Promise<string[][]> {
  const layout = await extractPdfLayout(bytes);
  return layout.map((r) => r.cells.map((c) => c.text));
}

type ColumnRole = "lineNo" | "itemCode" | "name" | "koreanName" | "spec" | "pcs" | "ea" | "ct" | "qtyAmbiguous" | "other";

interface ColumnBand {
  index: number;
  role: ColumnRole;
  headerText: string;
  center: number;
  minX: number;
  maxX: number;
}

function classifyHeaderCell(text: string): ColumnRole {
  const t = text.trim();
  const compact = t.replace(/\s+/g, "");
  if (/^(?:순번|NO\.?|번호)$/i.test(compact)) return "lineNo";
  if (/품목코드|품번|제품코드/i.test(compact)) return "itemCode";
  if (/국문명/i.test(compact)) return "koreanName";
  if (/품명|품목명|제품명/.test(compact)) return "name";
  if (/규격/.test(compact)) return "spec";

  // Price/amount columns MUST be excluded BEFORE unit checks so "단가(PCS)" is NEVER classified as PCS!
  if (/단가|금액|합계|공급가|부가세|비고|적요|price|amount/i.test(compact)) return "other";

  // Unit-priority check FIRST: e.g. "수량(PCS)", "발주수량 (PCS)" MUST be classified as PCS, NEVER EA!
  if (/(?:^|[^a-z])pcs(?:$|[^a-z])|낱개|개입수/i.test(t)) return "pcs";
  if (/(?:^|[^a-z])(?:ct|ctn)(?:$|[^a-z])|카톤|박스/i.test(t)) return "ct";
  if (/(?:^|[^a-z])ea(?:$|[^a-z])|단상자/i.test(t)) return "ea";

  // Quantity header with NO explicit unit (e.g. "수량", "발주수량") -> ambiguous, requires manual confirmation!
  if (/수량|발주수량|qty/i.test(t)) return "qtyAmbiguous";

  return "other";
}

function buildColumnBands(headerRow: PdfRow): ColumnBand[] {
  const sorted = [...headerRow.cells].sort((a, b) => a.xCenter - b.xCenter);
  return sorted.map((cell, idx) => {
    const prev = sorted[idx - 1];
    const next = sorted[idx + 1];
    const minX = prev ? (prev.xCenter + cell.xCenter) / 2 : Number.NEGATIVE_INFINITY;
    const maxX = next ? (cell.xCenter + next.xCenter) / 2 : Number.POSITIVE_INFINITY;
    return {
      index: idx,
      role: classifyHeaderCell(cell.text),
      headerText: cell.text,
      center: cell.xCenter,
      minX,
      maxX,
    };
  });
}

function mapRowToColumns(row: PdfRow, bands: ColumnBand[]): Record<ColumnRole, string> {
  const buckets: Record<ColumnRole, string[]> = {
    lineNo: [],
    itemCode: [],
    name: [],
    koreanName: [],
    spec: [],
    pcs: [],
    ea: [],
    ct: [],
    qtyAmbiguous: [],
    other: [],
  };

  for (const cell of row.cells) {
    let matchedBand = bands.find((b) => cell.xCenter >= b.minX && cell.xCenter < b.maxX);
    if (!matchedBand && bands.length > 0) {
      matchedBand = bands.reduce((best, cur) =>
        Math.abs(cur.center - cell.xCenter) < Math.abs(best.center - cell.xCenter) ? cur : best
      );
    }
    if (matchedBand) {
      buckets[matchedBand.role].push(cell.text);
    }
  }

  return {
    lineNo: buckets.lineNo.join(" ").trim(),
    itemCode: buckets.itemCode.join("").replace(/\s+/g, "").trim(),
    name: buckets.name.join(" ").trim(),
    koreanName: buckets.koreanName.join(" ").trim(),
    spec: buckets.spec.join(" ").trim(),
    pcs: buckets.pcs.join(" ").trim(),
    ea: buckets.ea.join(" ").trim(),
    ct: buckets.ct.join(" ").trim(),
    qtyAmbiguous: buckets.qtyAmbiguous.join(" ").trim(),
    other: buckets.other.join(" ").trim(),
  };
}

function isTableHeaderRow(row: string[]): boolean {
  return (
    row.some((c) => /품명|품목명|제품명/.test(c.replace(/\s+/g, ""))) &&
    row.some((c) => /규격|EA|수량|PCS|QTY/i.test(c.replace(/\s+/g, "")))
  );
}

function isTableBoundaryRow(joined: string): boolean {
  return /합계|소계|납기(?:요청)?일자|납품처|비고|결제조건/.test(joined);
}

export function parsePoPdfLayout(layoutRows: PdfRow[], catalog: PoCatalogItem[]): ParsedPoPdf {
  const rawRows = layoutRows.map((r) => r.cells.map((c) => c.text));
  let orderNo = "";
  let customerName = "";
  let businessNo = "";
  let orderDate = "";
  let dueDate = "";
  let dueDateRaw = "";
  const dueDateExpressions: string[] = [];
  let hasSplitDelivery = false;
  let hasMonthOnlyDue = false;
  let deliveryLocation = "";
  const noteLines: string[] = [];
  const warnings: string[] = [];
  let partialParseBlocked = false;

  const fullText = rawRows.map((r) => r.join(" ")).join("\n");
  const preferDomestic = /웨트러스트|등록번호|납품처|국내|오송|세종/.test(fullText);

  // Pass 1: Extract document-level metadata across all pages
  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    const joined = row.join(" ");
    const compact = joined.replace(/\s+/g, "");

    if (!orderNo) {
      const m = joined.match(/(?:NO\.?|발주번호)\s*[:.]?\s*([A-Za-z0-9][A-Za-z0-9\-_/.]+)/i);
      if (m) {
        orderNo = m[1].trim();
      } else if (/문서번호/.test(compact)) {
        const docM = compact.match(/문서번호[:.]?([A-Za-z0-9\-_/.]+)/i);
        if (docM) orderNo = docM[1].trim();
      }
    }

    if (!orderDate && /발행일자|발주일자/.test(compact)) {
      const d = parseKoreanDate(joined);
      if (d) {
        orderDate = d;
      } else {
        const ymd8 = compact.match(/(20\d{2})(\d{2})(\d{2})/);
        if (ymd8 && isValidCalendarDate(Number(ymd8[1]), Number(ymd8[2]), Number(ymd8[3]))) {
          orderDate = `${ymd8[1]}-${ymd8[2]}-${ymd8[3]}`;
        }
      }
    }

    if (!businessNo && /등록번호/.test(compact)) {
      const m = joined.match(/(\d{3}\s*-\s*\d{2}\s*-\s*\d{5})/);
      if (m) businessNo = m[1].replace(/\s+/g, "");
    }

    if (!customerName) {
      const sanghoIdx = row.findIndex((c) => /^상\s*호$/.test(c.trim()));
      if (sanghoIdx >= 0 && row[sanghoIdx + 1]) {
        customerName = row[sanghoIdx + 1].trim();
      } else if (/상호/.test(compact)) {
        // Spaced ECOUNT PO form: "[76]상 | [97]호 | [128]( | [134]주 | [140]) | [159]씨아이티 | [353]상 | [375]호 | ..."
        const leftPart = compact.split("상호")[1] ?? "";
        const cleaned = leftPart.trim();
        if (cleaned) customerName = cleaned;
      }
    }

    if (!dueDate && /납기(?:요청)?일자|납기일/.test(compact)) {
      // Collect all delivery date expressions in the due-date window (for split-delivery detection P-5 / AC-12)
      const windowRows = rawRows.slice(Math.max(0, i - 2), Math.min(rawRows.length, i + 4));
      const foundExprs: string[] = [];
      const phaseLabels = new Set<string>();
      for (const wr of windowRows) {
        const wj = wr.join(" ").trim();
        if (!wj) continue;
        // Skip unrelated header lines like 발행일자 / 등록번호
        if (/발행일자|발주일자|등록번호/.test(wj) && !/납기/.test(wj)) continue;
        const phaseMatches = wj.match(/\d+\s*차/g);
        if (phaseMatches) {
          for (const pm of phaseMatches) phaseLabels.add(pm.replace(/\s+/g, ""));
        }
        const fullDateMatches = wj.match(/\d{4}\s*[년.\-/]\s*\d{1,2}\s*[월.\-/]\s*\d{1,2}\s*일?/g);
        if (fullDateMatches) {
          for (const fm of fullDateMatches) {
            const norm = fm.replace(/\s+/g, " ").trim();
            if (!foundExprs.includes(norm)) foundExprs.push(norm);
          }
        }
        const monthMatches = wj.match(/20\d{2}\s*년\s*\d{1,2}\s*월(?!\s*\d{1,2}\s*일)/g);
        if (monthMatches) {
          for (const mm of monthMatches) {
            const norm = mm.replace(/\s+/g, " ").trim();
            if (!foundExprs.includes(norm)) foundExprs.push(norm);
          }
        }
      }
      if (foundExprs.length > 0) {
        dueDateExpressions.push(...foundExprs);
        dueDateRaw = windowRows
          .map((wr) => wr.join(" ").trim())
          .filter((wj) => wj && (/\d+\s*차|20\d{2}|납기/.test(wj)) && !/발행일자|발주일자|등록번호/.test(wj))
          .join(" / ");
      }
      if (foundExprs.length >= 2 || phaseLabels.size >= 2) {
        hasSplitDelivery = true;
        warnings.push(
          `분할 납기(${Math.max(foundExprs.length, phaseLabels.size)}개 일정) 감지: "${dueDateRaw || foundExprs.join(", ")}" — 1차 범위에서는 자동 접수할 수 없습니다. 원문을 확인해 처리하세요.`
        );
      }

      const d = parseKoreanDate(joined);
      if (d) {
        dueDate = d;
        if (!dueDateRaw) dueDateRaw = joined.trim();
      } else {
        for (const wr of windowRows) {
          const wj = wr.join(" ");
          if (/발행일자|발주일자/.test(wj) && !/납기/.test(wj)) continue;
          const exact = parseKoreanDate(wj);
          if (exact) {
            dueDate = exact;
            break;
          }
        }
        if (!dueDate) {
          for (const wr of windowRows) {
            const wj = wr.join(" ");
            const ym = wj.match(/(20\d{2})\s*년\s*(\d{1,2})\s*월/);
            if (ym) {
              const year = Number(ym[1]);
              const month = Number(ym[2]);
              const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
              dueDate = `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
              hasMonthOnlyDue = true;
              warnings.push(
                `납기일이 월 단위('${year}년 ${month}월')로만 표기되어 말일(${dueDate})로 임시 입력했습니다. 실제 납기일을 확인·수정하세요.`
              );
              break;
            }
          }
        }
      }
    }

    if (!deliveryLocation) {
      const locIdx = row.findIndex((c) => /^납품처$/.test(c));
      if (locIdx >= 0 && row[locIdx + 1]) {
        deliveryLocation = row.slice(locIdx + 1).join(" ").trim();
      }
    }

    const noteIdx = row.findIndex((c) => /^비고$/.test(c));
    if (noteIdx >= 0 && row.length > noteIdx + 1) {
      noteLines.push(row.slice(noteIdx + 1).join(" ").trim());
    }
  }

  // Pass 2: Extract table lines across ALL pages (never stop at page subtotals!)
  const lines: ParsedPoLine[] = [];
  let inTable = false;
  let seenAnyHeader = false;
  let columnBands: ColumnBand[] = [];
  let hasEaHeader = false;
  let hasAmbiguousQtyHeader = false;
  let ambiguousHeaderLabel = "";
  let missingEaWarningAdded = false;
  let ambiguousQtyWarningAdded = false;

  for (let i = 0; i < layoutRows.length; i++) {
    const row = rawRows[i];
    const joined = row.join(" ");

    if (isTableHeaderRow(row)) {
      seenAnyHeader = true;
      inTable = true;
      columnBands = buildColumnBands(layoutRows[i]);
      hasEaHeader = columnBands.some((b) => b.role === "ea");
      const ambigBand = columnBands.find((b) => b.role === "qtyAmbiguous");
      hasAmbiguousQtyHeader = Boolean(ambigBand);
      ambiguousHeaderLabel = ambigBand?.headerText ?? "수량";

      if (!hasEaHeader && !missingEaWarningAdded) {
        missingEaWarningAdded = true;
        warnings.push(
          hasAmbiguousQtyHeader
            ? `PDF 표에 단위가 명시된 EA 열이 없고 '${ambiguousHeaderLabel}' 열만 존재합니다. 낱개(PCS) 혼동을 막기 위해 EA 수량을 직접 확인·입력하세요.`
            : "PDF 표에 EA(단상자 수량) 열이 없습니다. PCS(낱개)는 자동 대입하지 않으므로 EA 수량을 직접 입력하세요."
        );
      }
      if (hasAmbiguousQtyHeader && !hasEaHeader && !ambiguousQtyWarningAdded) {
        ambiguousQtyWarningAdded = true;
      }
      continue;
    }

    if (inTable && isTableBoundaryRow(joined)) {
      // End current table section (e.g. page subtotal) but keep scanning subsequent pages!
      inTable = false;
      continue;
    }

    if (!inTable) {
      // Detect orphaned numbered item rows that appear after a subtotal without a repeated header
      if (seenAnyHeader && columnBands.length > 0 && !isTableBoundaryRow(joined)) {
        const probe = mapRowToColumns(layoutRows[i], columnBands);
        const probeLineNo = parseIntCell(probe.lineNo);
        const prevPage = i > 0 ? layoutRows[i - 1]?.page : undefined;
        const curPage = layoutRows[i].page;
        const looksLikeItemRow =
          probeLineNo !== null &&
          probeLineNo > 0 &&
          Boolean(probe.name) &&
          (parseIntCell(probe.ea) !== null ||
            parseIntCell(probe.pcs) !== null ||
            parseIntCell(probe.qtyAmbiguous) !== null);

        if (looksLikeItemRow) {
          if (curPage !== undefined && prevPage !== undefined && curPage > prevPage) {
            // Continuation on a new page without repeated header -> resume table with prior columnBands
            inTable = true;
          } else {
            partialParseBlocked = true;
            if (!warnings.some((w) => w.includes("합계 행 이후"))) {
              warnings.push(
                "합계 행 이후에 추가 품목으로 보이는 행이 감지되어 일부만 읽혔을 수 있습니다. PDF 원본을 확인하세요."
              );
            }
            continue;
          }
        } else {
          continue;
        }
      } else {
        continue;
      }
    }

    const mapped = mapRowToColumns(layoutRows[i], columnBands);
    const lineNo = parseIntCell(mapped.lineNo);
    if (lineNo === null || lineNo <= 0) continue;

    const rawName = mapped.koreanName || mapped.name;
    const spec = mapped.spec;
    const pdfItemCode = mapped.itemCode;
    const pcs = parseIntCell(mapped.pcs);
    const ea = hasEaHeader ? parseIntCell(mapped.ea) : null;
    const ambigQty = !hasEaHeader && hasAmbiguousQtyHeader ? parseIntCell(mapped.qtyAmbiguous) : null;
    const ct = parseIntCell(mapped.ct);

    if (!rawName && !pdfItemCode) continue;

    // CRITICAL: Never silently substitute PCS (individual pieces) or unit-less quantity for EA!
    const orderQty = ea !== null && ea > 0 ? ea : 0;
    let needsQtyReview = ea === null || ea <= 0;
    let qtyWarning: string | null = null;

    if (needsQtyReview) {
      if (ambigQty !== null) {
        qtyWarning = `헤더('${ambiguousHeaderLabel}')에 단위(EA/PCS)가 없어 자동 대입 제외 (추출값 ${ambigQty.toLocaleString("ko-KR")} — 단상자 EA 수량 직접 입력 필요)`;
      } else if (pcs !== null) {
        qtyWarning = `EA 수량 없음 (PCS ${pcs.toLocaleString("ko-KR")}${ct !== null ? ` · CT ${ct.toLocaleString("ko-KR")}` : ""} — 낱개 PCS는 자동 대입 제외, 단상자 EA 수량 직접 입력 필요)`;
      } else {
        qtyWarning = "EA 수량 미확인 — 발주수량(EA)을 직접 입력하세요.";
      }
    } else if (ea !== null && pcs !== null) {
      const packCount = extractPackCount(spec);
      if (packCount !== null && ea * packCount !== pcs) {
        needsQtyReview = true;
        qtyWarning = `EA(${ea.toLocaleString("ko-KR")}) × ${packCount}pcs = ${(ea * packCount).toLocaleString("ko-KR")} ≠ PCS(${pcs.toLocaleString("ko-KR")}) — 수량 확인 필요`;
      }
    }

    // Prefer exact ECOUNT code match when the PDF itself includes a 품목코드 column
    const exactByCode = pdfItemCode
      ? catalog.find((c) => c.ecountCode.toUpperCase() === pdfItemCode.toUpperCase()) ?? null
      : null;
    const matched = exactByCode
      ? { item: exactByCode, reason: "정확 일치(PDF 품목코드)" }
      : matchPoCatalogItem(rawName, spec, catalog, preferDomestic);
    lines.push({
      lineNo,
      rawName: rawName || pdfItemCode,
      spec,
      pcs,
      ea,
      orderQty,
      ct,
      needsQtyReview,
      qtyWarning,
      finishedItemCode: matched.item?.ecountCode ?? pdfItemCode,
      finishedItemName: matched.item?.name ?? (rawName || pdfItemCode),
      finishedItemSpec: matched.item?.spec ?? spec,
      matched: Boolean(matched.item),
      matchReason: matched.reason,
    });
  }

  if (!seenAnyHeader) {
    warnings.push("발주 품목 표(품명·규격·EA 등)를 찾지 못했습니다. 스캔 이미지 PDF이거나 지원되지 않는 양식일 수 있습니다.");
  }

  return {
    orderNo,
    customerName,
    businessNo,
    orderDate,
    dueDate,
    dueDateRaw,
    dueDateExpressions,
    hasSplitDelivery,
    hasMonthOnlyDue,
    deliveryLocation,
    note: noteLines.join(" / "),
    warnings,
    partialParseBlocked,
    lines,
    rawRows,
  };
}

export async function parsePoPdfBuffer(
  bytes: Uint8Array,
  catalog: PoCatalogItem[]
): Promise<ParsedPoPdf> {
  const layout = await extractPdfLayout(bytes);
  const parsed = parsePoPdfLayout(layout, catalog);

  // Automatic OCR fallback when PDF has no text layer (scanned image PDF)
  if (layout.length === 0 || (parsed.lines.length === 0 && layout.length < 5)) {
    const { extractPoPdfWithOcr, isGeminiOcrConfigured } = await import("./po-pdf-ocr");
    if (!isGeminiOcrConfigured()) {
      parsed.warnings.push(
        "스캔 이미지 PDF 감지 — OCR 자동 추출을 사용하려면 .env에 GEMINI_API_KEY를 설정하세요. (현재는 '직접 입력·보정'으로 처리 가능)"
      );
      return parsed;
    }
    try {
      const ocrResult = await extractPoPdfWithOcr(bytes, catalog);
      if (ocrResult && (ocrResult.lines.length > 0 || ocrResult.orderNo || ocrResult.customerName)) {
        return ocrResult;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "OCR 호출 오류";
      parsed.warnings.push(`OCR 자동 추출 실패(${msg}) — '직접 입력·보정'으로 처리하세요.`);
    }
  }

  return parsed;
}
