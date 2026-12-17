import fs from "node:fs";
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { parsePurchaseOrderExcel } from "@/modules/procurement";
import { SEED_ITEMS, SEED_VENDORS } from "../prisma/seed-data";

const REAL_PO_EXCEL_PATH =
  "C:/Users/wettrust/.gemini/antigravity/brain/20e360b1-6173-4962-a770-7a9d674d748b/.user_uploaded/media_1797400122237_4ece6710.xlsx";

const mockVendors = SEED_VENDORS.map((v, idx) => ({
  id: `v-${idx + 1}`,
  code: v.code ?? null,
  name: v.name,
  legalName: v.legalName ?? null,
  aliases: v.aliases ?? [],
  taxType: v.taxType,
}));

const vendorIdByName = new Map(mockVendors.map((v) => [v.name, v.id]));

const mockItems = SEED_ITEMS.map((it, idx) => ({
  id: `i-${idx + 1}`,
  name: it.name,
  vendorId: it.vendorName ? vendorIdByName.get(it.vendorName) ?? null : null,
  vendorName: it.vendorName ?? null,
  vendorItemCode: it.vendorItemCode ?? null,
  ecountItemCode: null,
  rawNameAliases: it.rawNameAliases ?? [],
  unit: it.unit ?? "ea",
  spec: it.spec ?? null,
  defaultUnitPrice: it.defaultUnitPrice ?? null,
  paymentType: it.paymentType ?? ("PAID" as const),
}));

describe("Excel PO Auto-Mapping Importer", () => {
  it("parses synthetic PO Excel with ASAP date, decimal qty/price, cancelled row skip, and consigned/location inference", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Sheet1 (2)");
    ws.getRow(10).values = [
      null,
      null,
      null,
      null,
      "일자",
      "요청일",
      "입고일",
      "입고수량",
      "업체",
      "품목",
      "품목코드",
      "규격",
      "내용",
      "수량",
      "단가",
      "금액",
      "세액",
      "합계",
    ];
    ws.getRow(11).values = [
      null,
      null,
      null,
      "11월마감",
      "11/2/2026",
      "ASAP",
      null,
      null,
      "마이픽셀아트",
      "이너수 설명서(의료기기)-5차",
      null,
      "동구밭에 사급 제공",
      "8월출하 발주분",
      11500,
      34.5,
    ];
    ws.getRow(12).values = [
      null,
      null,
      null,
      "발주취소",
      "11/2/2026",
      "11/18/2026",
      null,
      null,
      "좋은상자",
      "취소된 단상자",
      null,
      "발주취소함",
      null,
      5000,
      0,
    ];
    ws.getRow(13).values = [
      null,
      null,
      null,
      "12월마감",
      "11/30/2026",
      "12/21/2026",
      null,
      null,
      "청주씨엠씨",
      "국내용 인클리어 필름",
      null,
      null,
      "650,000pcs",
      2.5,
      43000,
    ];

    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const result = await parsePurchaseOrderExcel({
      buffer: buf,
      vendors: mockVendors,
      items: mockItems,
      defaultDeliveryLocation: "코스메카코리아(주)",
    });

    expect(result.sheetName).toBe("Sheet1 (2)");
    expect(result.headerRowNumber).toBe(10);
    expect(result.rows.length).toBe(2);
    expect(result.skipped.length).toBe(1);
    expect(result.skipped[0].reason).toContain("발주취소");

    const r1 = result.rows[0];
    expect(r1.orderDate).toBe("2026-11-02");
    expect(r1.requestedDeliveryDate).toBe("2026-11-02");
    expect(r1.matchedVendorName).toBe("마이픽셀아트");
    expect(r1.deliveryLocation).toBe("동구밭");
    expect(r1.isConsigned).toBe(true);
    expect(r1.orderQty).toBe(11500);
    expect(r1.unitPrice).toBe(34.5);
    expect(r1.warnings.some((w) => w.includes("ASAP"))).toBe(true);

    const r2 = result.rows[1];
    expect(r2.matchedVendorName).toBe("청주씨엠씨");
    expect(r2.unit).toBe("R/L");
    expect(r2.orderQty).toBe(2.5);
    expect(r2.deliveryLocation).toBe("코스메카코리아(주)");
  });

  it("auto-maps the real attached cumulative PO Excel file (Sheet1 (2), 2026-06 ~ 2026-12)", async () => {
    if (!fs.existsSync(REAL_PO_EXCEL_PATH)) return;
    const buf = fs.readFileSync(REAL_PO_EXCEL_PATH);
    const result = await parsePurchaseOrderExcel({
      buffer: buf,
      vendors: mockVendors,
      items: mockItems,
      defaultDeliveryLocation: "코스메카코리아(주)",
    });

    expect(result.sheetName).toBe("Sheet1 (2)");
    expect(result.headerRowNumber).toBe(10);
    expect(result.rows.length).toBeGreaterThan(250);
    expect(result.availableMonths).toContain("2026-11");
    expect(result.availableMonths).toContain("2026-12");
    // Cancelled row 99 and empty stock-check rows (40,41,43,44,46) must be skipped cleanly
    expect(result.skipped.some((s) => s.rowNumber === 99 && s.reason.includes("발주취소"))).toBe(
      true
    );
    // Row 249 (마이픽셀아트 11,500 * 34.5원) must parse accurately
    const row249 = result.rows.find((r) => r.rowNumber === 249);
    expect(row249).toBeDefined();
    expect(row249?.matchedVendorName).toBe("마이픽셀아트");
    expect(row249?.orderQty).toBe(11500);
    expect(row249?.unitPrice).toBe(34.5);
    // Row 275 (청주씨엠씨 2.5 R/L) must parse decimal qty & unit R/L
    const row275 = result.rows.find((r) => r.rowNumber === 275);
    expect(row275?.orderQty).toBe(2.5);
    expect(row275?.unit).toBe("R/L");
  });
});
