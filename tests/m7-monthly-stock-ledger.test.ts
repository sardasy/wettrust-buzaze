import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { parseEcountStockGrid } from "../src/modules/m7/consumption/stock-import";
import {
  buildMonthlyReconReportWorkbook,
  derivePcsPerPack,
  parseMonthlyStockWorkbook,
  reconcileMonthlyStock,
} from "../src/modules/m7/consumption/monthly-stock-ledger";

const WAREHOUSES = [
  { code: "SEJONG", name: "세종 창고", ecountWarehouseCode: "W-SJ" },
  { code: "NEWNNEW", name: "뉴앤뉴", ecountWarehouseCode: "W-NN" },
  { code: "DIA", name: "다이아제약", ecountWarehouseCode: "W-DIA" },
];

async function makeWorkbookBuffer(
  builder: (wb: ExcelJS.Workbook) => void
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  builder(wb);
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}

describe("stock-import: ERP 재고현황 메타열 무시 및 세종(W-SJ) 합산 유지", () => {
  it("규격명·재고PCS·재고EA·안전재고EA를 미매핑 창고로 분류하지 않고 파이온텍+세종을 W-SJ로 합산한다", () => {
    const grid = [
      ["회사명 : (주)웨트러스트 / 2026/11/30 / 재고현황"],
      [
        "품목코드",
        "품목명",
        "규격명",
        "재고PCS",
        "재고EA",
        "세종 R&D센터",
        "파이온텍(3PL)",
        "안전재고EA",
      ],
      ["CKRAL00601A1", "이너감 아로마 라벤더", "6PCS", 24618, 4103, 100, 4003, 500],
      ["CKRCM10001A0", "이너감 비건 쿨링", "100ml", 2622, 2622, 0, 2622, 100],
    ];

    const res = parseEcountStockGrid(grid, { warehouses: WAREHOUSES });

    expect(res.detectedAsOfDate).toBe("2026-11-30");
    expect(res.unmappedWarehouseColumns ?? []).toEqual([]);
    const byCode = new Map(res.rows.map((r) => [r.itemCode, Number(r.qty.toString())]));
    // 합산 유지: 100 + 4003 = 4103 EA
    expect(byCode.get("CKRAL00601A1")).toBe(4103);
    expect(byCode.get("CKRCM10001A0")).toBe(2622);
    expect(res.rows.every((r) => r.warehouseCode === "W-SJ")).toBe(true);
  });
});

describe("monthly-stock-ledger: 단위 환산(PCS/팩) 및 다중시트 일자별 수불부 파싱", () => {
  it("규격·단위/용량·품목명에서 PCS/팩 환산 계수를 정확히 추출한다", () => {
    expect(derivePcsPerPack({ ledgerPackSpec: "6개입", itemSpec: "6PCS" })).toBe(6);
    expect(derivePcsPerPack({ ledgerPackSpec: "20개입", itemSpec: null })).toBe(20);
    expect(derivePcsPerPack({ ledgerPackSpec: null, itemSpec: "12PCS" })).toBe(12);
    expect(derivePcsPerPack({ ledgerPackSpec: null, itemSpec: "30ml" })).toBe(1);
    expect(derivePcsPerPack({ ledgerPackSpec: null, itemSpec: "100g" })).toBe(1);
    expect(derivePcsPerPack({ ledgerPackSpec: null, itemSpec: "[SET]" })).toBe(1);
    // ERP 규격명이 액상(40ml)이면 수불부에 내박스 입수(20개입)가 적혀 있어도 1로 환산
    expect(derivePcsPerPack({ ledgerPackSpec: "40ml(20개입)", itemSpec: "40ml" })).toBe(1);
    expect(
      derivePcsPerPack({
        ledgerPackSpec: null,
        itemSpec: null,
        itemName: "이너감 페미닌클렌징 젤 [3PCS]",
      })
    ).toBe(3);
    expect(derivePcsPerPack({ ledgerPackSpec: null, itemSpec: null, itemName: "기타" })).toBe(1);
  });

  it("제품(포장실) + 제품(창고) (뒤 공백 포함) 일자별 수불부에서 기준월 말일 열을 선택하고 LOT 현황을 추출한다", async () => {
    const buf = await makeWorkbookBuffer((wb) => {
      const wsPack = wb.addWorksheet("제품(포장실)");
      wsPack.addRow(["웨트러스트 제품 재고현황 (포장실)"]);
      wsPack.addRow([]);
      wsPack.addRow([
        "No",
        "품목코드",
        "품목",
        "단위/용량",
        "입수",
        "Lot no",
        "사용기한",
        "로케이션",
        "10/31 재고",
        "11/27 재고",
        "11/27 재고",
        "11/30 재고",
      ]);
      wsPack.addRow([
        1,
        "CKRAL00601A1",
        "Innergarm Aroma Lavender [6PCS]",
        "6개입",
        144,
        "26T001",
        "281211",
        "포장실",
        50,
        100,
        120,
        { formula: "120+18", result: 138 },
      ]);
      wsPack.addRow([
        2,
        "CKRCM10001A0",
        "Innergarm Vegan Cooling",
        "100ml",
        100,
        "26R001",
        "290419",
        "포장실",
        10,
        20,
        20,
        32,
      ]);
      wsPack.addRow([
        3,
        "MKRIA00601A0",
        "INCLEAR VA [6PCS]",
        "6개입",
        144,
        "26V001",
        "290101",
        "포장실",
        0,
        0,
        0,
        120,
      ]);

      // Trailing space in sheet name matching real workbook
      const wsWh = wb.addWorksheet("제품(창고) ");
      wsWh.addRow(["웨트러스트 제품 재고현황 (창고)"]);
      wsWh.addRow([]);
      wsWh.addRow([
        "구분",
        "품목코드",
        "품  목",
        "박스당수량",
        "Lot no",
        "유통기한",
        "위치",
        "10/31재고",
        "11/27재고",
        "11/30재고",
      ]);
      wsWh.addRow([
        1,
        "CKRAL00601A1",
        "Innergarm Aroma Lavender [6PCS]",
        "144(6*24box)",
        "26T001",
        "28.12.11",
        "H14-14-6",
        10000,
        20000,
        14000,
      ]);
      wsWh.addRow([
        2,
        "CKRAL00601A1",
        "Innergarm Aroma Lavender [6PCS]",
        "144(6*24box)",
        "26T001",
        "28.12.11",
        "H14-13-6",
        5000,
        10480,
        10480,
      ]);
      wsWh.addRow([
        3,
        "CKRCM10001A0",
        "Innergarm Vegan Cooling",
        "100",
        "26R001",
        "29.04.19",
        "H13-9-5",
        1000,
        2590,
        2590,
      ]);
      wsWh.addRow([
        4,
        "MKRIA00601A0",
        "INCLEAR VA [6PCS]",
        "144",
        "26V001",
        "29.01.01",
        "H15-1-1",
        0,
        0,
        35712,
      ]);
      wsWh.addRow([
        5,
        "ZERO001",
        "제로 품목",
        "100",
        "",
        "",
        "H15-1-2",
        0,
        0,
        "-",
      ]);
    });

    const parsed = await parseMonthlyStockWorkbook(buf, "2026-11");

    expect(parsed.unitMode).toBe("PCS");
    expect(parsed.sourceColumns).toContain("제품(포장실) 11/30 재고");
    expect(parsed.sourceColumns).toContain("제품(창고) 11/30재고");

    const lav = parsed.items.get("CKRAL00601A1");
    expect(lav?.warehouseQty.toString()).toBe("24480");
    expect(lav?.packagingQty.toString()).toBe("138");
    expect(lav?.totalQty.toString()).toBe("24618");

    const va = parsed.items.get("MKRIA00601A0");
    expect(va?.warehouseQty.toString()).toBe("35712");
    expect(va?.packagingQty.toString()).toBe("120");
    expect(va?.totalQty.toString()).toBe("35832");

    // LOT현황은 수량 > 0인 행만 추출
    expect(parsed.lotRows.length).toBe(7);
    expect(parsed.lotRows.some((r) => r.itemCode === "ZERO001")).toBe(false);

    // 대조 계산 검증
    const recon = reconcileMonthlyStock({
      parsed,
      ecountEaByCode: new Map([
        ["CKRAL00601A1", 4103],
        ["CKRCM10001A0", 2622],
      ]),
      itemMetaByCode: new Map([
        ["CKRAL00601A1", { name: "Innergarm Aroma Lavender", spec: "6PCS" }],
        ["CKRCM10001A0", { name: "Innergarm Vegan Cooling", spec: "100ml" }],
        ["MKRIA00601A0", { name: "INCLEAR VA", spec: "6PCS" }],
      ]),
    });

    const byCode = new Map(recon.lines.map((l) => [l.itemCode, l]));
    expect(byCode.get("CKRAL00601A1")).toMatchObject({
      pcsPerPack: 6,
      erpEaQty: "4103",
      ecountQty: "24618",
      warehouseQty: "24480",
      packagingQty: "138",
      mfrQty: "24618",
      diffQty: "0",
      status: "MATCH",
    });
    expect(byCode.get("CKRCM10001A0")).toMatchObject({
      pcsPerPack: 1,
      erpEaQty: "2622",
      ecountQty: "2622",
      mfrQty: "2622",
      diffQty: "0",
      status: "MATCH",
    });
    expect(byCode.get("MKRIA00601A0")).toMatchObject({
      pcsPerPack: 6,
      erpEaQty: "0",
      ecountQty: "0",
      mfrQty: "35832",
      diffQty: "35832",
      status: "SURPLUS",
    });
    expect(byCode.get("MKRIA00601A0")?.causeEstimate).toContain("ERP 미등록");

    // 4시트 엑셀 보고서 생성 검증
    const reportBuf = await buildMonthlyReconReportWorkbook({
      yearMonth: "2026-11",
      manufacturerCode: "SEJONG",
      warehouseCode: "W-SJ",
      fileName: "261130_웨트러스트_재고현황(통합).xlsx",
      unitMode: parsed.unitMode,
      sourceColumns: parsed.sourceColumns,
      lines: recon.lines,
      lotRows: parsed.lotRows,
    });

    const wbOut = new ExcelJS.Workbook();
    await wbOut.xlsx.load(Buffer.from(reportBuf) as unknown as Parameters<typeof wbOut.xlsx.load>[0]);
    expect(wbOut.worksheets.map((w) => w.name)).toEqual([
      "요약",
      "대조표",
      "차이목록",
      "LOT현황",
    ]);
    // 차이목록에는 MKRIA00601A0 1건만 (헤더 포함 2행)
    expect(wbOut.getWorksheet("차이목록")?.rowCount).toBe(2);
    // LOT현황에는 7건 + 헤더 1행 = 8행
    expect(wbOut.getWorksheet("LOT현황")?.rowCount).toBe(8);
  });

  it("기존 단순 3열(품목코드·품명·재고수량) 월말 재고표도 하위 호환으로 정상 파싱·대조된다", async () => {
    const buf = await makeWorkbookBuffer((wb) => {
      const ws = wb.addWorksheet("월말재고");
      ws.addRow(["품목코드", "품명", "재고수량"]);
      ws.addRow(["MAT-001", "단상자", 1200]);
      ws.addRow(["MAT-002", "파우치", 500]);
    });

    const parsed = await parseMonthlyStockWorkbook(buf, "2026-11");
    expect(parsed.unitMode).toBe("EA");
    expect(parsed.lotRows).toEqual([]);
    expect(parsed.items.get("MAT-001")?.totalQty.toString()).toBe("1200");

    const recon = reconcileMonthlyStock({
      parsed,
      ecountEaByCode: new Map([
        ["MAT-001", 1200],
        ["MAT-002", 550],
      ]),
      itemMetaByCode: new Map([
        ["MAT-001", { name: "단상자", spec: "ea" }],
        ["MAT-002", { name: "파우치", spec: "ea" }],
      ]),
    });

    const byCode = new Map(recon.lines.map((l) => [l.itemCode, l]));
    expect(byCode.get("MAT-001")?.status).toBe("MATCH");
    expect(byCode.get("MAT-002")?.diffQty).toBe("-50");
    expect(byCode.get("MAT-002")?.status).toBe("SHORTAGE");
  });
});
