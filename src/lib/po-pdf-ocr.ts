import { GoogleGenAI } from "@google/genai";

export interface OcrCatalogItem {
  ecountCode: string;
  name: string;
  spec: string | null;
  kind: string;
}

export interface OcrParsedPoLine {
  lineNo: number;
  rawName: string;
  spec: string;
  pcs: number | null;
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

export interface OcrParsedPoPdf {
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
  lines: OcrParsedPoLine[];
  rawRows: string[][];
}

export interface RawOcrPoLine {
  lineNo?: number | null;
  itemCode?: string | null;
  rawName?: string | null;
  spec?: string | null;
  pcs?: number | null;
  ea?: number | null;
  ct?: number | null;
  unitLabel?: string | null;
}

export interface RawOcrPoPayload {
  orderNo?: string | null;
  customerName?: string | null;
  businessNo?: string | null;
  orderDate?: string | null;
  dueDate?: string | null;
  dueDateRaw?: string | null;
  dueDateExpressions?: string[] | null;
  hasSplitDelivery?: boolean | null;
  deliveryLocation?: string | null;
  note?: string | null;
  lines?: RawOcrPoLine[] | null;
}

const PO_OCR_JSON_SCHEMA = {
  type: "object",
  properties: {
    orderNo: { type: "string", description: "Purchase order number / document number" },
    customerName: { type: "string", description: "Buyer / customer company name" },
    businessNo: { type: "string", description: "Business registration number (e.g. 123-45-67890) if present" },
    orderDate: { type: "string", description: "Order issue date in YYYY-MM-DD format, or empty string" },
    dueDate: { type: "string", description: "Requested delivery date in YYYY-MM-DD format, or empty string" },
    dueDateRaw: { type: "string", description: "Exact raw delivery date text from the document" },
    dueDateExpressions: {
      type: "array",
      items: { type: "string" },
      description: "All distinct delivery date expressions if split delivery exists",
    },
    hasSplitDelivery: { type: "boolean", description: "True if 2 or more separate delivery dates/phases exist" },
    deliveryLocation: { type: "string", description: "Delivery destination / warehouse / factory" },
    note: { type: "string", description: "Remarks or notes" },
    lines: {
      type: "array",
      items: {
        type: "object",
        properties: {
          lineNo: { type: "integer" },
          itemCode: { type: "string", description: "Explicit item/SKU code if printed on the PO" },
          rawName: { type: "string", description: "Product name as printed" },
          spec: { type: "string", description: "Pack specification e.g. 3PCS, 6PCS, 10PCS, 12PCS" },
          pcs: { type: ["integer", "null"], description: "Individual pieces quantity (PCS) ONLY if explicitly labeled PCS" },
          ea: {
            type: ["integer", "null"],
            description:
              "Unit-box EA quantity ONLY if explicitly labeled EA/BOX/단상자. NEVER copy PCS or CT into ea!",
          },
          ct: { type: ["integer", "null"], description: "Carton quantity (CT/CTN/BOX) if explicitly labeled" },
          unitLabel: { type: "string", description: "Original unit header label on the document" },
        },
        required: ["rawName"],
      },
    },
  },
  required: ["lines"],
};

const OCR_PROMPT = [
  "You are an expert SCM document extractor for Korean, Japanese, and English Purchase Orders (발주서 / 발주요청서 / 注文書).",
  "Extract the purchase order header and line items from this scanned PDF into the requested JSON schema.",
  "CRITICAL UNIT SAFETY RULES:",
  "1. NEVER put PCS (낱개) or CT (카톤) quantities into the `ea` field. Put `ea` ONLY when the document explicitly specifies unit-box EA (EA / 단상자 / 個 / 箱 when it means retail unit box). If only PCS or CT is printed, set `ea` to null.",
  "2. Preserve exact item codes (e.g. MJPI000301C1, MKRIA00601A0) if visible.",
  "3. Format orderDate and dueDate strictly as YYYY-MM-DD when full date is visible; if only month is visible, leave dueDate as the last day of that month and put exact text in dueDateRaw.",
  "4. If there are 2 or more delivery schedules/phases (e.g. 1차/2차/3차), set hasSplitDelivery=true and list all expressions in dueDateExpressions.",
].join("\n");

function toPosIntOrNull(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const n = Math.round(v);
  return n > 0 ? n : null;
}

function normalizeDateField(raw: string | null | undefined): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/(\d{4})\s*[년.\-/]\s*(\d{1,2})\s*[월.\-/]\s*(\d{1,2})/);
  if (!m) return "";
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return "";
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function matchCatalogSimple(
  rawName: string,
  spec: string,
  catalog: OcrCatalogItem[]
): { item: OcrCatalogItem | null; reason: string } {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/인클리어|インクリア/g, "inclear")
      .replace(/웨트러스트|ウェットトラスト/g, "wettrust")
      .replace(/[^a-z0-9가-힣]+/g, " ")
      .trim();
  const nName = norm(rawName);
  const specM = spec.match(/(\d+)\s*(?:pcs|p\b|개입|입|本)/i);
  const nSpec = specM ? `${specM[1]}pcs` : "";

  let best: { item: OcrCatalogItem; score: number } | null = null;
  for (const item of catalog) {
    let score = 0;
    const iName = norm(item.name);
    const iSpecM = (item.spec ?? "").match(/(\d+)\s*(?:pcs|p\b|개입|입|本)/i);
    const iSpec = iSpecM ? `${iSpecM[1]}pcs` : "";
    for (const tok of nName.split(" ").filter((t) => t.length >= 2)) {
      if (iName.includes(tok)) score += 3;
    }
    if (nSpec && iSpec && nSpec === iSpec) score += 5;
    if (score >= 5 && (!best || score > best.score)) best = { item, score };
  }
  return best ? { item: best.item, reason: "OCR 품명·규격 매칭" } : { item: null, reason: "미매칭" };
}

function extractPackCount(spec: string | null | undefined): number | null {
  if (!spec) return null;
  const m = spec.match(/(\d+)\s*(?:pcs|p\b|개입|입|本)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function normalizeOcrPoResult(
  raw: RawOcrPoPayload,
  catalog: OcrCatalogItem[],
  modelName: string
): OcrParsedPoPdf {
  const orderNo = (raw.orderNo ?? "").trim();
  const customerName = (raw.customerName ?? "").trim();
  const businessNo = (raw.businessNo ?? "").replace(/\s+/g, "").trim();
  const orderDate = normalizeDateField(raw.orderDate);
  const dueDate = normalizeDateField(raw.dueDate);
  const dueDateRaw = (raw.dueDateRaw ?? "").trim() || dueDate;
  const dueDateExpressions = Array.isArray(raw.dueDateExpressions)
    ? raw.dueDateExpressions.map((x) => String(x).trim()).filter(Boolean)
    : dueDate
      ? [dueDate]
      : [];
  const hasSplitDelivery = Boolean(raw.hasSplitDelivery) || dueDateExpressions.length >= 2;
  const hasMonthOnlyDue = Boolean(
    dueDateRaw &&
      /20\d{2}\s*[년.\-/]\s*\d{1,2}\s*월?(?!\s*\d{1,2})/.test(dueDateRaw) &&
      !/\d{4}\s*[년.\-/]\s*\d{1,2}\s*[월.\-/]\s*\d{1,2}/.test(dueDateRaw)
  );
  const deliveryLocation = (raw.deliveryLocation ?? "").trim();
  const note = (raw.note ?? "").trim();

  const warnings: string[] = [
    `스캔 이미지 PDF — OCR(${modelName}) 자동 추출 결과입니다. 원본 PDF와 품목·수량·납기를 대조한 뒤 확정하세요.`,
  ];
  if (hasSplitDelivery) {
    warnings.push(
      `분할 납기(${Math.max(2, dueDateExpressions.length)}개 일정) 감지: "${dueDateRaw || dueDateExpressions.join(", ")}" — 원문을 확인해 처리하세요.`
    );
  }

  const preferDomestic = /국내|내수|노블스|웨트러스트|다이아|뉴앤뉴/.test(
    `${customerName} ${deliveryLocation} ${note}`
  );

  const rawLines = Array.isArray(raw.lines) ? raw.lines : [];
  const lines: OcrParsedPoLine[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const rl = rawLines[i];
    const rawName = (rl.rawName ?? "").trim();
    const itemCode = (rl.itemCode ?? "").replace(/\s+/g, "").trim();
    const spec = (rl.spec ?? "").trim();
    if (!rawName && !itemCode) continue;

    const pcs = toPosIntOrNull(rl.pcs);
    const ea = toPosIntOrNull(rl.ea);
    const ct = toPosIntOrNull(rl.ct);
    const orderQty = ea !== null ? ea : 0;

    let needsQtyReview = ea === null;
    let qtyWarning: string | null = null;

    if (needsQtyReview) {
      if (pcs !== null) {
        qtyWarning = `OCR 추출: EA 수량 없음 (PCS ${pcs.toLocaleString("ko-KR")}${ct !== null ? ` · CT ${ct.toLocaleString("ko-KR")}` : ""} — 낱개 PCS는 자동 대입 제외, 단상자 EA 수량 확인 필요)`;
      } else if (ct !== null) {
        qtyWarning = `OCR 추출: EA 수량 없음 (CT ${ct.toLocaleString("ko-KR")} — 단상자 EA 수량 직접 입력 필요)`;
      } else {
        qtyWarning = "OCR 추출: EA 수량 미확인 — 원본 PDF를 확인해 직접 입력하세요.";
      }
    } else if (ea !== null && pcs !== null) {
      const pack = extractPackCount(spec);
      if (pack !== null && ea * pack !== pcs) {
        needsQtyReview = true;
        qtyWarning = `OCR 추출: EA(${ea.toLocaleString("ko-KR")}) × ${pack}pcs ≠ PCS(${pcs.toLocaleString("ko-KR")}) — 수량 확인 필요`;
      }
    }

    const exact = itemCode
      ? catalog.find((c) => c.ecountCode.toUpperCase() === itemCode.toUpperCase()) ?? null
      : null;
    const matched = exact
      ? { item: exact, reason: "정확 일치(OCR 품목코드)" }
      : matchCatalogSimple(rawName, spec, catalog);

    lines.push({
      lineNo: typeof rl.lineNo === "number" && rl.lineNo > 0 ? Math.round(rl.lineNo) : i + 1,
      rawName: rawName || itemCode,
      spec,
      pcs,
      ea,
      orderQty,
      ct,
      needsQtyReview,
      qtyWarning,
      finishedItemCode: matched.item?.ecountCode ?? itemCode,
      finishedItemName: matched.item?.name ?? (rawName || itemCode),
      finishedItemSpec: matched.item?.spec ?? spec,
      matched: Boolean(matched.item),
      matchReason: matched.reason,
    });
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
    note,
    warnings,
    partialParseBlocked: false,
    ocrUsed: true,
    ocrModel: modelName,
    lines,
    rawRows: [],
  };
}

export function isGeminiOcrConfigured(): boolean {
  return Boolean((process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim());
}

const DEFAULT_OCR_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-4-hydrogen"];

function isRetryableModelError(err: unknown): boolean {
  const status =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status?: number }).status)
      : typeof err === "object" && err !== null && "statusCode" in err
        ? Number((err as { statusCode?: number }).statusCode)
        : 0;
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) return true;
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /429|503|rate limit|high demand|overloaded|unavailable/i.test(msg);
}

/**
 * Extract structured Purchase Order data from a scanned (image-only) PDF using
 * Gemini Interactions API (@google/genai) with automatic fallback across models on 429/503.
 * Returns null if GEMINI_API_KEY is not configured.
 */
export async function extractPoPdfWithOcr(
  bytes: Uint8Array,
  catalog: OcrCatalogItem[]
): Promise<OcrParsedPoPdf | null> {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  if (!apiKey) return null;

  const preferred = (process.env.GEMINI_OCR_MODEL || "").trim();
  const models = preferred
    ? [preferred, ...DEFAULT_OCR_MODELS.filter((m) => m !== preferred)]
    : DEFAULT_OCR_MODELS;

  const ai = new GoogleGenAI({ apiKey });
  const base64Pdf = Buffer.from(bytes).toString("base64");
  let lastErr: unknown = null;

  for (const modelName of models) {
    try {
      const interaction = await ai.interactions.create({
        model: modelName,
        store: false,
        input: [
          {
            type: "document",
            data: base64Pdf,
            mime_type: "application/pdf",
          },
          {
            type: "text",
            text: OCR_PROMPT,
          },
        ],
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: PO_OCR_JSON_SCHEMA,
        },
      });

      const text = (interaction.output_text ?? "").trim();
      if (!text) continue;

      const parsedJson = JSON.parse(text) as RawOcrPoPayload;
      return normalizeOcrPoResult(parsedJson, catalog, modelName);
    } catch (err) {
      lastErr = err;
      if (isRetryableModelError(err)) continue;
      throw err;
    }
  }

  if (lastErr) throw lastErr;
  return null;
}
