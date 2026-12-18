import { describe, expect, it } from "vitest";
import { parseEcountStockGrid, StockImportError } from "../src/modules/m7/consumption/stock-import";

const WAREHOUSES = [
  { ecountWarehouseCode: "W-DIA", name: "다이아", code: "DIA" },
  { ecountWarehouseCode: "W-CSK", name: "코스메카코리아(주)", code: "CSK" },
];

describe("ECOUNT 재고현황 엑셀 파싱 (stock-import)", () => {
  it("제목 행 아래 머리글을 찾아 창고코드·품목코드·재고수량을 읽고 같은 키는 합산한다", () => {
    const grid = [
      ["재고현황(창고별)", null, null, null],
      ["창고코드", "품목코드", "품목명", "재고수량"],
      ["W-DIA", "WT0001", "외통", "1,200"],
      ["W-DIA", "WT0001", "외통", 300],
      ["W-CSK", "WT0002", "피스톤", 50.5],
      ["합계", null, null, 1550.5],
    ];
    const r = parseEcountStockGrid(grid, { warehouses: WAREHOUSES });
    expect(r.headerRowNumber).toBe(2);
    expect(r.rows.map((x) => [x.warehouseCode, x.itemCode, x.qty.toString()])).toEqual([
      ["W-DIA", "WT0001", "1500"],
      ["W-CSK", "WT0002", "50.5"],
    ]);
    expect(r.skipped).toEqual([]);
  });

  it("창고명만 있으면 제조소 이름으로 창고코드를 찾고, 모르는 창고는 건너뛴다", () => {
    const grid = [
      ["창고명", "품목코드", "현재고"],
      ["코스메카코리아", "WT0001", 10],
      ["알수없는창고", "WT0002", 5],
    ];
    const r = parseEcountStockGrid(grid, { warehouses: WAREHOUSES });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].warehouseCode).toBe("W-CSK");
    expect(r.skipped[0].reason).toContain("WT0002");
  });

  it("창고 열이 없으면 선택한 창고로 넣고, 선택도 없으면 오류를 낸다", () => {
    const grid = [
      ["품목코드", "재고"],
      ["WT0001", 7],
    ];
    const r = parseEcountStockGrid(grid, { warehouses: WAREHOUSES, defaultWarehouseCode: "W-DIA" });
    expect(r.usedDefaultWarehouse).toBe(true);
    expect(r.rows[0]).toMatchObject({ warehouseCode: "W-DIA", itemCode: "WT0001" });

    expect(() => parseEcountStockGrid(grid, { warehouses: WAREHOUSES })).toThrow(StockImportError);
    expect(() => parseEcountStockGrid(grid, { warehouses: WAREHOUSES, defaultWarehouseCode: "NOPE" })).toThrow(
      /등록되지 않은 창고/
    );
  });

  it("품목코드 머리글이 없으면 오류", () => {
    expect(() => parseEcountStockGrid([["a", "b"]], { warehouses: WAREHOUSES })).toThrow(/품목코드/);
  });
});
