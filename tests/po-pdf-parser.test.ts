import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parsePoPdfBuffer, type PoCatalogItem } from "../src/lib/po-pdf-parser";

const SAMPLE_CATALOG: PoCatalogItem[] = [
  { ecountCode: "MKRIA00601A0", name: "INCLEAR VA", spec: "6PCS", kind: "FINISHED" },
  { ecountCode: "MKRIA01201A0", name: "INCLEAR VA", spec: "12PCS", kind: "FINISHED" },
  { ecountCode: "MJPI001001C1", name: "INCLEAR", spec: "10PCS", kind: "FINISHED" },
];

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

    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[0]).toMatchObject({
      lineNo: 1,
      rawName: "인클리어 VA",
      spec: "6pcs",
      pcs: 34560,
      orderQty: 5760,
      ct: 60,
      finishedItemCode: "MKRIA00601A0",
      matched: true,
    });
    expect(parsed.lines[1]).toMatchObject({
      lineNo: 2,
      rawName: "인클리어 VA",
      spec: "12pcs",
      pcs: 55296,
      orderQty: 4608,
      ct: 96,
      finishedItemCode: "MKRIA01201A0",
      matched: true,
    });
  });
});
