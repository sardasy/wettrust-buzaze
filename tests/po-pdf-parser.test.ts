import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseKoreanDate,
  parsePoPdfBuffer,
  parsePoPdfLayout,
  type PdfCell,
  type PdfRow,
  type PoCatalogItem,
} from "../src/lib/po-pdf-parser";

const SAMPLE_CATALOG: PoCatalogItem[] = [
  { ecountCode: "MKRIA00601A0", name: "INCLEAR VA", spec: "6PCS", kind: "FINISHED" },
  { ecountCode: "MKRIA01201A0", name: "INCLEAR VA", spec: "12PCS", kind: "FINISHED" },
  { ecountCode: "MJPI001001C1", name: "INCLEAR", spec: "10PCS", kind: "FINISHED" },
];

function makeCell(text: string, x: number, y: number, width = 40): PdfCell {
  return { text, x, xEnd: x + width, xCenter: x + width / 2, y };
}

describe("발주요청서 PDF 자동 파싱 (po-pdf-parser)", () => {
  it("노블스 인클리어 VA 실제 PDF에서 발주번호·발행일·납기일·납품처·비고·2개 라인을 정확히 추출한다", async () => {
    const pdfPath = join(process.cwd(), "fixtures", "m7", "노블스_발주요청서_인클리어VA_231212.pdf");
    const bytes = new Uint8Array(await readFile(pdfPath));
    const parsed = await parsePoPdfBuffer(bytes, SAMPLE_CATALOG);

    expect(parsed.orderNo).toBe("novels-23-1212-01");
    expect(parsed.customerName).toBe("㈜노블스");
    expect(parsed.businessNo).toBe("424-88-01732");
    expect(parsed.orderDate).toBe("2023-12-12");
    expect(parsed.dueDate).toBe("2024-02-06");
    expect(parsed.deliveryLocation).toBe("오송 파이온텍 창고");
    expect(parsed.note).toContain("UDI 코드 스티커");
    expect(parsed.warnings).toHaveLength(0);

    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[0]).toMatchObject({
      lineNo: 1,
      rawName: "인클리어 VA",
      spec: "6pcs",
      pcs: 34560,
      ea: 5760,
      orderQty: 5760,
      ct: 60,
      needsQtyReview: false,
      qtyWarning: null,
      finishedItemCode: "MKRIA00601A0",
      matched: true,
    });
    expect(parsed.lines[1]).toMatchObject({
      lineNo: 2,
      rawName: "인클리어 VA",
      spec: "12pcs",
      pcs: 55296,
      ea: 4608,
      orderQty: 4608,
      ct: 96,
      needsQtyReview: false,
      qtyWarning: null,
      finishedItemCode: "MKRIA01201A0",
      matched: true,
    });
  });

  it("표에 빈 셀(PCS 누락 등)이 있어도 x좌표 기준으로 열이 밀리지 않고 EA·CT를 정확히 읽는다", () => {
    const layout: PdfRow[] = [
      { y: 700, cells: [makeCell("NO. test-shift-01", 40, 700)] },
      {
        y: 560,
        cells: [
          makeCell("순번", 40, 560),
          makeCell("품명", 120, 560),
          makeCell("규격", 240, 560),
          makeCell("PCS", 320, 560),
          makeCell("EA", 400, 560),
          makeCell("CT", 480, 560),
        ],
      },
      // PCS cell (x=320) is intentionally MISSING!
      {
        y: 540,
        cells: [
          makeCell("1", 40, 540),
          makeCell("인클리어 VA", 120, 540),
          makeCell("6pcs", 240, 540),
          makeCell("5,760", 400, 540),
          makeCell("60", 480, 540),
        ],
      },
    ];

    const parsed = parsePoPdfLayout(layout, SAMPLE_CATALOG);
    expect(parsed.lines).toHaveLength(1);
    expect(parsed.lines[0]).toMatchObject({
      lineNo: 1,
      rawName: "인클리어 VA",
      spec: "6pcs",
      pcs: null,
      ea: 5760,
      orderQty: 5760,
      ct: 60,
      needsQtyReview: false,
      finishedItemCode: "MKRIA00601A0",
      matched: true,
    });
  });

  it("EA 열이 없으면 낱개(PCS) 수량을 EA 발주수량으로 절대 대입하지 않고 수동 확인(orderQty=0)으로 표시한다", () => {
    const layout: PdfRow[] = [
      { y: 700, cells: [makeCell("NO. test-no-ea-01", 40, 700)] },
      {
        y: 560,
        cells: [
          makeCell("순번", 40, 560),
          makeCell("품명", 120, 560),
          makeCell("규격", 240, 560),
          makeCell("PCS", 340, 560),
          makeCell("CT", 440, 560),
        ],
      },
      {
        y: 540,
        cells: [
          makeCell("1", 40, 540),
          makeCell("인클리어 VA", 120, 540),
          makeCell("6pcs", 240, 540),
          makeCell("34,560", 340, 540),
          makeCell("60", 440, 540),
        ],
      },
    ];

    const parsed = parsePoPdfLayout(layout, SAMPLE_CATALOG);
    expect(parsed.warnings.some((w) => w.includes("EA"))).toBe(true);
    expect(parsed.lines).toHaveLength(1);
    expect(parsed.lines[0].pcs).toBe(34560);
    expect(parsed.lines[0].ea).toBeNull();
    expect(parsed.lines[0].orderQty).toBe(0);
    expect(parsed.lines[0].needsQtyReview).toBe(true);
    expect(parsed.lines[0].qtyWarning).toContain("자동 대입 제외");
  });

  it("EA × 규격(pcs) ≠ PCS 불일치 시 needsQtyReview 경고를 발생시킨다", () => {
    const layout: PdfRow[] = [
      {
        y: 560,
        cells: [
          makeCell("순번", 40, 560),
          makeCell("품명", 120, 560),
          makeCell("규격", 240, 560),
          makeCell("PCS", 320, 560),
          makeCell("EA", 400, 560),
        ],
      },
      {
        y: 540,
        cells: [
          makeCell("1", 40, 540),
          makeCell("인클리어 VA", 120, 540),
          makeCell("6pcs", 240, 540),
          makeCell("99,999", 320, 540),
          makeCell("5,760", 400, 540),
        ],
      },
    ];

    const parsed = parsePoPdfLayout(layout, SAMPLE_CATALOG);
    expect(parsed.lines[0].orderQty).toBe(5760);
    expect(parsed.lines[0].needsQtyReview).toBe(true);
    expect(parsed.lines[0].qtyWarning).toContain("≠ PCS");
  });

  it("복수 품목 후보가 동점이면 임의로 선택하지 않고 미매칭(수동 선택)으로 남긴다", () => {
    const ambiguousCatalog: PoCatalogItem[] = [
      { ecountCode: "MKRIA00601A0", name: "INCLEAR VA", spec: "6PCS", kind: "FINISHED" },
      { ecountCode: "MKRIA00601A1", name: "INCLEAR VA", spec: "6PCS", kind: "FINISHED" },
    ];
    const layout: PdfRow[] = [
      {
        y: 560,
        cells: [
          makeCell("순번", 40, 560),
          makeCell("품명", 120, 560),
          makeCell("규격", 240, 560),
          makeCell("EA", 340, 560),
        ],
      },
      {
        y: 540,
        cells: [
          makeCell("1", 40, 540),
          makeCell("인클리어 VA", 120, 540),
          makeCell("6pcs", 240, 540),
          makeCell("100", 340, 540),
        ],
      },
    ];

    const parsed = parsePoPdfLayout(layout, ambiguousCatalog);
    expect(parsed.lines[0].matched).toBe(false);
    expect(parsed.lines[0].finishedItemCode).toBe("");
    expect(parsed.lines[0].matchReason).toContain("복수 후보 동점");
  });

  it("유효하지 않은 달력 날짜(2024.02.31 등)는 빈 문자열로 거절한다", () => {
    expect(parseKoreanDate("2024. 02. 06")).toBe("2024-02-06");
    expect(parseKoreanDate("2024. 02. 31")).toBe("");
    expect(parseKoreanDate("2024년 13월 01일")).toBe("");
  });

  it("[P1] '수량(PCS)' 헤더는 EA가 아니라 PCS로 판별하고 낱개 수량을 EA에 대입하지 않는다", () => {
    const layout: PdfRow[] = [
      { page: 1, y: 700, cells: [makeCell("NO. test-pcs-header-01", 40, 700)] },
      {
        page: 1,
        y: 560,
        cells: [
          makeCell("순번", 40, 560),
          makeCell("품명", 120, 560),
          makeCell("규격", 240, 560),
          makeCell("수량(PCS)", 340, 560),
          makeCell("CT", 440, 560),
        ],
      },
      {
        page: 1,
        y: 540,
        cells: [
          makeCell("1", 40, 540),
          makeCell("인클리어 VA", 120, 540),
          makeCell("6pcs", 240, 540),
          makeCell("34,560", 340, 540),
          makeCell("60", 440, 540),
        ],
      },
    ];

    const parsed = parsePoPdfLayout(layout, SAMPLE_CATALOG);
    expect(parsed.lines).toHaveLength(1);
    expect(parsed.lines[0].pcs).toBe(34560);
    expect(parsed.lines[0].ea).toBeNull();
    expect(parsed.lines[0].orderQty).toBe(0);
    expect(parsed.lines[0].needsQtyReview).toBe(true);
    expect(parsed.lines[0].qtyWarning).toContain("자동 대입 제외");
  });

  it("[P1] 단위가 명시되지 않은 '수량' 헤더만 있을 때는 자동 대입하지 않고 수동 확인을 요구한다", () => {
    const layout: PdfRow[] = [
      {
        page: 1,
        y: 560,
        cells: [
          makeCell("순번", 40, 560),
          makeCell("품명", 120, 560),
          makeCell("규격", 240, 560),
          makeCell("수량", 340, 560),
        ],
      },
      {
        page: 1,
        y: 540,
        cells: [
          makeCell("1", 40, 540),
          makeCell("인클리어 VA", 120, 540),
          makeCell("6pcs", 240, 540),
          makeCell("5,760", 340, 540),
        ],
      },
    ];

    const parsed = parsePoPdfLayout(layout, SAMPLE_CATALOG);
    expect(parsed.lines).toHaveLength(1);
    expect(parsed.lines[0].ea).toBeNull();
    expect(parsed.lines[0].orderQty).toBe(0);
    expect(parsed.lines[0].needsQtyReview).toBe(true);
    expect(parsed.lines[0].qtyWarning).toContain("단위(EA/PCS)가 없어");
  });

  it("[P1] 페이지별 합계가 있는 다중 페이지 PDF에서 2페이지 품목까지 누락 없이 이어 읽는다", () => {
    const layout: PdfRow[] = [
      { page: 1, y: 700, cells: [makeCell("NO. multi-page-01", 40, 700)] },
      {
        page: 1,
        y: 560,
        cells: [
          makeCell("순번", 40, 560),
          makeCell("품명", 120, 560),
          makeCell("규격", 240, 560),
          makeCell("PCS", 320, 560),
          makeCell("EA", 400, 560),
          makeCell("CT", 480, 560),
        ],
      },
      {
        page: 1,
        y: 540,
        cells: [
          makeCell("1", 40, 540),
          makeCell("인클리어 VA", 120, 540),
          makeCell("6pcs", 240, 540),
          makeCell("34,560", 320, 540),
          makeCell("5,760", 400, 540),
          makeCell("60", 480, 540),
        ],
      },
      { page: 1, y: 200, cells: [makeCell("합계", 120, 200), makeCell("5,760", 400, 200)] },
      // Page 2 header & item
      {
        page: 2,
        y: 700,
        cells: [
          makeCell("순번", 40, 700),
          makeCell("품명", 120, 700),
          makeCell("규격", 240, 700),
          makeCell("PCS", 320, 700),
          makeCell("EA", 400, 700),
          makeCell("CT", 480, 700),
        ],
      },
      {
        page: 2,
        y: 680,
        cells: [
          makeCell("2", 40, 680),
          makeCell("인클리어 VA", 120, 680),
          makeCell("12pcs", 240, 680),
          makeCell("55,296", 320, 680),
          makeCell("4,608", 400, 680),
          makeCell("96", 480, 680),
        ],
      },
      { page: 2, y: 200, cells: [makeCell("합계", 120, 200), makeCell("10,368", 400, 200)] },
    ];

    const parsed = parsePoPdfLayout(layout, SAMPLE_CATALOG);
    expect(parsed.partialParseBlocked).toBe(false);
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[0].finishedItemCode).toBe("MKRIA00601A0");
    expect(parsed.lines[0].orderQty).toBe(5760);
    expect(parsed.lines[1].finishedItemCode).toBe("MKRIA01201A0");
    expect(parsed.lines[1].orderQty).toBe(4608);
  });
});
