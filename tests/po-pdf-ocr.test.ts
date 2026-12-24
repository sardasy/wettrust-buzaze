import { describe, expect, it } from "vitest";
import { normalizeOcrPoResult } from "@/lib/po-pdf-ocr";
import { parsePoPdfBuffer } from "@/lib/po-pdf-parser";
import { classifyParsedQueueStatus } from "@/modules/m7/order-intake";

const CATALOG = [
  { ecountCode: "MJPI000301C1", name: "INCLEAR 3P", spec: "3PCS", kind: "FINISHED" },
  { ecountCode: "MKRIA00601A0", name: "INCLEAR VA", spec: "6PCS", kind: "FINISHED" },
];

describe("po-pdf-ocr (scanned PDF Gemini OCR normalization & safety)", () => {
  it("normalizes scanned HMS PO payload, preserves unit safety (never copies PCS to EA), and forces NEEDS_PARSE_REVIEW", () => {
    const parsed = normalizeOcrPoResult(
      {
        orderNo: "HMS-WT20261104-1",
        customerName: "Hanamisui Inc.",
        orderDate: "2026-11-04",
        dueDate: "2026-12-15",
        deliveryLocation: "Japan Warehouse",
        lines: [
          {
            lineNo: 1,
            itemCode: "MJPI000301C1",
            rawName: "インクリア 3本入",
            spec: "3PCS",
            pcs: 168480,
            ea: null,
            ct: 195,
          },
          {
            lineNo: 2,
            rawName: "인클리어 VA",
            spec: "6PCS",
            pcs: 34560,
            ea: 5760,
            ct: 60,
          },
        ],
      },
      CATALOG,
      "gemini-4-hydrogen"
    );

    expect(parsed.ocrUsed).toBe(true);
    expect(parsed.orderNo).toBe("HMS-WT20261104-1");
    expect(parsed.dueDate).toBe("2026-12-15");
    expect(parsed.lines).toHaveLength(2);

    // Line 1: PCS-only -> ea MUST stay null, needsQtyReview MUST be true
    expect(parsed.lines[0].finishedItemCode).toBe("MJPI000301C1");
    expect(parsed.lines[0].matched).toBe(true);
    expect(parsed.lines[0].pcs).toBe(168480);
    expect(parsed.lines[0].ea).toBeNull();
    expect(parsed.lines[0].orderQty).toBe(0);
    expect(parsed.lines[0].needsQtyReview).toBe(true);

    // Line 2: EA matches PCS/6 -> valid EA
    expect(parsed.lines[1].ea).toBe(5760);
    expect(parsed.lines[1].orderQty).toBe(5760);
    expect(parsed.lines[1].needsQtyReview).toBe(false);

    // Even if all lines had valid EA, ocrUsed=true MUST classify as NEEDS_PARSE_REVIEW (never silent auto-accept)
    const classified = classifyParsedQueueStatus({
      orderNo: parsed.orderNo,
      customerName: parsed.customerName,
      businessNo: parsed.businessNo,
      orderDate: parsed.orderDate,
      dueDate: parsed.dueDate,
      ocrUsed: true,
      deliveryLocation: parsed.deliveryLocation,
      note: parsed.note,
      lines: [
        {
          lineNo: 1,
          rawName: "인클리어 VA",
          spec: "6PCS",
          pcs: 34560,
          ea: 5760,
          ct: 60,
          needsQtyReview: false,
          qtyWarning: null,
          finishedItemCode: "MKRIA00601A0",
          matched: true,
          matchReason: "exact",
        },
      ],
    });
    expect(classified.status).toBe("NEEDS_PARSE_REVIEW");
    expect(classified.blockingReasons.some((r) => r.includes("OCR"))).toBe(true);
  });

  it("gracefully warns about GEMINI_API_KEY when a scanned (0-text) PDF is parsed without API key", async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    const prevGoogle = process.env.GOOGLE_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    try {
      const blankScannedPdf = new Uint8Array(
        Buffer.from(
          "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 200 200]/Parent 2 0 R>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000056 00000 n \n0000000111 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n182\n%%EOF\n"
        )
      );
      const res = await parsePoPdfBuffer(blankScannedPdf, CATALOG);
      expect(res.lines).toHaveLength(0);
      expect(res.warnings.some((w) => w.includes("GEMINI_API_KEY"))).toBe(true);
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
      if (prevGoogle !== undefined) process.env.GOOGLE_API_KEY = prevGoogle;
    }
  });
});
