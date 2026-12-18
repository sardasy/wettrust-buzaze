import { getDocumentProxy } from "unpdf";

export interface PoCatalogItem {
  ecountCode: string;
  name: string;
  spec: string | null;
  kind: string;
}

export interface ParsedPoLine {
  lineNo: number;
  rawName: string;
  spec: string;
  pcs: number | null;
  orderQty: number;
  ct: number | null;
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
  deliveryLocation: string;
  note: string;
  lines: ParsedPoLine[];
  rawRows: string[][];
}

function parseKoreanDate(text: string): string {
  // Matches "2023년 12 월 12 일", "2024. 02. 06", "2024-02-06", "2024/02/06"
  const m = text.match(/(\d{4})\s*[년.\-/]\s*(\d{1,2})\s*[월.\-/]\s*(\d{1,2})/);
  if (!m) return "";
  const y = m[1];
  const mo = m[2].padStart(2, "0");
  const d = m[3].padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

function parseIntCell(text: string | undefined): number | null {
  if (!text) return null;
  const cleaned = text.replace(/[,\s]/g, "");
  if (!/^\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isSafeInteger(n) ? n : null;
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

function matchCatalogItem(
  rawName: string,
  spec: string,
  catalog: PoCatalogItem[],
  preferDomestic: boolean
): { item: PoCatalogItem | null; reason: string } {
  const normName = normalizeName(rawName);
  const normSpec = normalizeSpec(spec);
  const nameTokens = normName.split(" ").filter(Boolean);

  let best: { item: PoCatalogItem; score: number; reason: string } | null = null;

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

    if (normSpec && itemNormSpec) {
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

    if (!best || score > best.score) {
      best = { item, score, reason: reasons.join(" · ") };
    }
  }

  return best ? { item: best.item, reason: best.reason } : { item: null, reason: "미매칭 (수동 선택 필요)" };
}

export async function extractPdfRows(bytes: Uint8Array): Promise<string[][]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const allRows: string[][] = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const items: Array<{ s: string; x: number; y: number }> = [];

    for (const raw of tc.items) {
      if (raw && typeof raw === "object" && "str" in raw && "transform" in raw) {
        const str = String((raw as { str: string }).str).trim();
        const tf = (raw as { transform: number[] }).transform;
        if (str && Array.isArray(tf) && tf.length >= 6) {
          items.push({ s: str, x: Math.round(tf[4]), y: Math.round(tf[5]) });
        }
      }
    }

    items.sort((a, b) => (Math.abs(b.y - a.y) > 5 ? b.y - a.y : a.x - b.x));

    const pageRows: Array<{ y: number; cells: Array<{ s: string; x: number }> }> = [];
    for (const it of items) {
      const last = pageRows[pageRows.length - 1];
      if (last && Math.abs(last.y - it.y) <= 5) {
        last.cells.push({ s: it.s, x: it.x });
      } else {
        pageRows.push({ y: it.y, cells: [{ s: it.s, x: it.x }] });
      }
    }

    for (const row of pageRows) {
      row.cells.sort((a, b) => a.x - b.x);
      allRows.push(row.cells.map((c) => c.s));
    }
  }

  return allRows;
}

export function parsePoPdfRows(rows: string[][], catalog: PoCatalogItem[]): ParsedPoPdf {
  let orderNo = "";
  let customerName = "";
  let businessNo = "";
  let orderDate = "";
  let dueDate = "";
  let deliveryLocation = "";
  const noteLines: string[] = [];

  const fullText = rows.map((r) => r.join(" ")).join("\n");
  const preferDomestic = /웨트러스트|등록번호|납품처|국내|오송|세종/.test(fullText);

  let tableHeaderIdx = -1;
  let colMap = { lineNo: 0, name: 1, spec: 2, pcs: 3, ea: 4, ct: 5 };

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const joined = row.join(" ");

    // Order number: "NO. novels-23-1212-01" or "발주번호 : ..."
    if (!orderNo) {
      const m = joined.match(/(?:NO\.?|발주번호)\s*[:.]?\s*([A-Za-z0-9][A-Za-z0-9\-_/.]+)/i);
      if (m) orderNo = m[1].trim();
    }

    // Order date: "발행일자 : 2023년 12 월 12 일" or "발주일자 ..."
    if (!orderDate && /발행일자|발주일자/.test(joined)) {
      const d = parseKoreanDate(joined);
      if (d) orderDate = d;
    }

    // Business registration number
    if (!businessNo && /등록번호/.test(joined)) {
      const m = joined.match(/(\d{3}\s*-\s*\d{2}\s*-\s*\d{5})/);
      if (m) businessNo = m[1].replace(/\s+/g, "");
    }

    // Customer name: "상호 ㈜노블스"
    if (!customerName) {
      const sanghoIdx = row.findIndex((c) => /^상호$/.test(c));
      if (sanghoIdx >= 0 && row[sanghoIdx + 1]) {
        customerName = row[sanghoIdx + 1].trim();
      }
    }

    // Due date: "납기요청일자 2024. 02. 06"
    if (!dueDate && /납기(?:요청)?일자|납기일/.test(joined)) {
      const d = parseKoreanDate(joined);
      if (d) dueDate = d;
    }

    // Delivery location: "납품처 오송 파이온텍 창고"
    if (!deliveryLocation) {
      const locIdx = row.findIndex((c) => /^납품처$/.test(c));
      if (locIdx >= 0 && row[locIdx + 1]) {
        deliveryLocation = row.slice(locIdx + 1).join(" ").trim();
      }
    }

    // Note: "비고 ※ ..."
    const noteIdx = row.findIndex((c) => /^비고$/.test(c));
    if (noteIdx >= 0 && row.length > noteIdx + 1) {
      noteLines.push(row.slice(noteIdx + 1).join(" ").trim());
    }

    // Table header detection
    if (tableHeaderIdx < 0 && row.some((c) => /품명/.test(c)) && row.some((c) => /규격|EA|수량|PCS/i.test(c))) {
      tableHeaderIdx = i;
      const findCol = (re: RegExp, fallback: number) => {
        const idx = row.findIndex((c) => re.test(c));
        return idx >= 0 ? idx : fallback;
      };
      colMap = {
        lineNo: findCol(/순번|NO/i, 0),
        name: findCol(/품명|제품명/i, 1),
        spec: findCol(/규격/i, 2),
        pcs: findCol(/PCS/i, 3),
        ea: findCol(/^EA$|수량|발주수량/i, 4),
        ct: findCol(/^CT$|카톤|박스/i, 5),
      };
    }
  }

  const lines: ParsedPoLine[] = [];
  if (tableHeaderIdx >= 0) {
    for (let i = tableHeaderIdx + 1; i < rows.length; i++) {
      const row = rows[i];
      const joined = row.join(" ");
      if (/합계|납기요청일자|납품처|비고|결제조건/.test(joined)) break;

      const lineNo = parseIntCell(row[colMap.lineNo]);
      if (lineNo === null || lineNo <= 0) continue;

      const rawName = (row[colMap.name] || "").trim();
      const spec = (row[colMap.spec] || "").trim();
      const pcs = parseIntCell(row[colMap.pcs]);
      const ea = parseIntCell(row[colMap.ea]);
      const ct = parseIntCell(row[colMap.ct]);

      // In Wettrust BOM/ProductionOrder, orderQty is in unit-box EA (fall back to pcs if ea missing)
      const orderQty = ea ?? pcs ?? 0;
      if (!rawName || orderQty <= 0) continue;

      const matched = matchCatalogItem(rawName, spec, catalog, preferDomestic);
      lines.push({
        lineNo,
        rawName,
        spec,
        pcs,
        orderQty,
        ct,
        finishedItemCode: matched.item?.ecountCode ?? "",
        finishedItemName: matched.item?.name ?? rawName,
        finishedItemSpec: matched.item?.spec ?? spec,
        matched: Boolean(matched.item),
        matchReason: matched.reason,
      });
    }
  }

  return {
    orderNo,
    customerName,
    businessNo,
    orderDate,
    dueDate,
    deliveryLocation,
    note: noteLines.join(" / "),
    lines,
    rawRows: rows,
  };
}

export async function parsePoPdfBuffer(
  bytes: Uint8Array,
  catalog: PoCatalogItem[]
): Promise<ParsedPoPdf> {
  const rows = await extractPdfRows(bytes);
  return parsePoPdfRows(rows, catalog);
}
