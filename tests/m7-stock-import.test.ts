import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  buildEcountSalesShipmentWorkbook,
  buildEcountWarehouseTransferWorkbook,
  ECOUNT_SALES_SHIPMENT_HEADERS,
  ECOUNT_TRANSFER_HEADERS,
} from "../src/modules/ecount-adapter";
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

  it("실제 ECOUNT 가로형 피벗 재고현황(파이온텍 3PL + 세종 R&D센터 → W-SJ 합산)을 정확히 파싱한다", () => {
    const mfrs = [
      { ecountWarehouseCode: "W-SJ", name: "세종 창고", code: "SEJONG" },
      { ecountWarehouseCode: "W-NN", name: "뉴앤뉴", code: "NEWNNEW" },
      { ecountWarehouseCode: "W-DIA", name: "다이아제약", code: "DIA" },
    ];
    const grid = [
      ["회사명 : (주)웨트러스트 / 2026/12/18"],
      ["품목코드", "품목명", "규격", "합계", "WT-3층", "세종 R&D센터", "파이온텍(3PL)", "뉴앤뉴"],
      ["CKRIE06001AC", "Inner感 Multicare Essence Gel", "60PCS", 2452, null, 86, "1,102", null],
      ["MKRI000301A0", "INCLEAR 3p", "3PCS", 86187, 12, null, "86,171", 500],
      ["ONLY-UNMAPPED-01", "본사전용품목", "EA", 50, 50, null, null, null],
      ["합계", null, null, 88689, 62, 86, 87273, 500],
      ["2026/12/18 오후 4:41:03"],
    ];

    const r = parseEcountStockGrid(grid, { warehouses: mfrs });
    expect(r.format).toBe("PIVOT");
    expect(r.rows.map((x) => [x.warehouseCode, x.itemCode, x.qty.toString()])).toEqual([
      ["W-SJ", "CKRIE06001AC", "1188"], // 86 + 1,102
      ["W-SJ", "MKRI000301A0", "86171"],
      ["W-NN", "MKRI000301A0", "500"],
    ]);
    expect(r.unmappedWarehouseColumns).toContain("WT-3층");
    expect(r.omittedRows).toHaveLength(1);
    expect(r.omittedRows?.[0]?.itemCode).toBe("ONLY-UNMAPPED-01");
    expect(r.omittedRows?.[0]?.reason).toContain("WT-3층");
  });
});

describe("실제 ECOUNT 웹자료올리기 양식 일치 검증 (창고이동 13열 · 판매입력 27열)", () => {
  it("창고이동입력 워크북이 실제 ECOUNT 13열 헤더와 순서·이름이 정확히 일치한다", async () => {
    const bytes = await buildEcountWarehouseTransferWorkbook([
      {
        transferDate: "2026-12-18",
        seq: "1",
        fromWarehouseCode: "W-SJ",
        toWarehouseCode: "W-NN",
        itemCode: "WT0001",
        itemName: "어플리케이터 용기",
        qty: 500,
        memo: "TR-20261218-0001",
      },
    ]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const ws = wb.getWorksheet("창고이동입력")!;
    expect(ws).toBeDefined();
    const header = (ws.getRow(1).values as unknown[]).slice(1);
    expect(header).toEqual([...ECOUNT_TRANSFER_HEADERS]);
    expect(header).toHaveLength(13);
    expect(ws.getRow(2).getCell(4).value).toBe("W-SJ");
    expect(ws.getRow(2).getCell(5).value).toBe("W-NN");
    expect(ws.getRow(2).getCell(9).value).toBe(500);
  });

  it("판매입력 워크북이 실제 ECOUNT 27열 헤더와 순서·이름이 정확히 일치한다", async () => {
    const bytes = await buildEcountSalesShipmentWorkbook([
      {
        shipDate: "2026-12-18",
        seq: "1",
        customerName: "㈜노블스",
        warehouseCode: "W-NN",
        itemCode: "MKRIA00601A0",
        itemName: "INCLEAR VA 6P",
        qty: 2880,
        lotNo: "LOT-2612A",
        memo: "novels-23-1212-01",
      },
    ]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const ws = wb.getWorksheet("판매입력")!;
    expect(ws).toBeDefined();
    const header = (ws.getRow(1).values as unknown[]).slice(1);
    expect(header).toEqual([...ECOUNT_SALES_SHIPMENT_HEADERS]);
    expect(header).toHaveLength(27);
    expect(ws.getRow(2).getCell(6).value).toBe("W-NN");
    expect(ws.getRow(2).getCell(14).value).toBe("MKRIA00601A0");
    expect(ws.getRow(2).getCell(17).value).toBe(2880);
    expect(ws.getRow(2).getCell(26).value).toBe("LOT-2612A");
  });

  it("세로형 재고 엑셀의 창고코드 열에 별칭(SEJONG·w-sj·세종)이 들어와도 표준 창고코드(W-SJ)로 정규화한다", () => {
    const res = parseEcountStockGrid(
      [
        ["품목코드", "창고코드", "재고수량"],
        ["IBX-WT-000-N01", "SEJONG", 200],
        ["IBX-WT-000-N01", "w-sj", 200],
        ["IBX-WT-000-N01", "세종", 101],
      ],
      {
        warehouses: [
          ...WAREHOUSES,
          { ecountWarehouseCode: "W-SJ", name: "세종 제조소", code: "SEJONG" },
        ],
      }
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].warehouseCode).toBe("W-SJ");
    expect(res.rows[0].qty.toString()).toBe("501");
    expect(res.rows[0].usable).toBe(true);
  });
});
