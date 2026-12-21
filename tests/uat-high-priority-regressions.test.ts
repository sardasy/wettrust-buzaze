import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { dec } from "../src/modules/m7/shared/decimal";
import { runMrp } from "../src/modules/m7/mrp/netting";
import { parseEcountStockGrid } from "../src/modules/m7/consumption/stock-import";
import { reconcileThreeWay } from "../src/modules/closing/reconcile";
import { parsePurchaseOrderExcel } from "../src/modules/procurement/excel-import";
import { resolveWarehouseCodeFromDeliveryLocation } from "../src/modules/procurement/ecount-export";

describe("UAT 높음(High) 7건 회귀 테스트", () => {
  it("[UAT-08] 세종→제조소 당일 창고이동 지시 후 과거/긴급 납기 MRP 재실행 시 이동 권고·신규 발주 모두 중복 0건", () => {
    const res = runMrp({
      today: "2026-12-21",
      stockSnapshotId: "snap-1",
      warehouseOf: { DIA: "W-DIA", SEJONG: "W-SJ" },
      storageWarehouseCode: "W-SJ",
      stock: [{ warehouseCode: "W-SJ", itemCode: "SBX-MKRIA006-01", qty: dec(6000), usable: true }],
      unpostedPostings: [],
      openPurchases: [],
      openTransfers: [
        {
          materialItemCode: "SBX-MKRIA006-01",
          fromWarehouseCode: "W-SJ",
          toWarehouseCode: "W-DIA",
          manufacturerId: "DIA",
          qty: dec(5760),
          expectedDate: "2026-12-21", // today (even when demand needDate is urgent/past)
        },
      ],
      demands: [
        {
          poLineId: "pl-1",
          manufacturerId: "DIA",
          dueDate: "2024-02-06",
          status: "CONFIRMED",
          orderQty: 5760,
          completedQty: 0,
          lines: [
            {
              id: "rl-1",
              bomLineNo: "1",
              materialItemCode: "SBX-MKRIA006-01",
              stage: "PRIMARY",
              procurementType: "WT_CONSIGNED",
              tracked: true,
              qtyPerBase: dec(1),
              baseQty: 1,
              bomUnit: "EA",
              stockUnit: "EA",
              conversionFactor: dec(1),
              lossRatePct: dec(0),
              grossStockQty: dec(5760),
              containerRule: "PROPORTIONAL",
              innerPerCarton: null,
            },
          ],
        },
      ],
    });
    const line = res.lines.find((l) => l.materialItemCode === "SBX-MKRIA006-01")!;
    expect(line.transferSuggestedQty.toNumber()).toBe(0);
    expect(line.suggestedQty.toNumber()).toBe(0);
    expect(line.sejongUsableQty.toNumber()).toBe(240);
  });

  it("[UAT-12] ECOUNT 재고 엑셀 상단 기준일(2026-11-01)을 자동 추출한다", () => {
    const parsed = parseEcountStockGrid(
      [
        ["창고별재고현황 (기준일: 2026-11-01)"],
        ["품목코드", "품목명", "세종 R&D센터", "다이아제약"],
        ["WT0001", "어플리케이터 용기", 50000, 0],
      ],
      {
        warehouses: [
          { code: "SEJONG", name: "세종 제조소", ecountWarehouseCode: "W-SJ" },
          { code: "DIA", name: "다이아", ecountWarehouseCode: "W-DIA" },
        ],
      }
    );
    expect(parsed.detectedAsOfDate).toBe("2026-11-01");
    expect(parsed.rows).toHaveLength(2);
  });

  it("[UAT-14] 협력업체 미등록 상태에서도 내부명세(사업자번호 없음)와 ECOUNT·홈택스가 정규화 업체명으로 1개 업체로 병합된다", () => {
    const summary = reconcileThreeWay({
      vendors: [],
      internalLines: [
        {
          vendorId: null,
          vendorNameRaw: "마이픽셀아트",
          businessRegNoRaw: null,
          supplyAmount: 100_000n,
          vatAmount: 10_000n,
          totalAmount: 110_000n,
        },
      ],
      ecountLines: [
        {
          vendorId: null,
          vendorNameRaw: "(주)마이픽셀아트",
          businessRegNoRaw: "110-47-09981",
          supplyAmount: 100_000n,
          vatAmount: 10_000n,
          totalAmount: 110_000n,
        },
      ],
      hometaxInvoices: [
        {
          vendorId: null,
          vendorNameRaw: "주식회사 마이픽셀아트",
          businessRegNoRaw: "110-47-09981",
          supplyAmount: 100_000n,
          vatAmount: 10_000n,
          totalAmount: 110_000n,
        },
      ],
    });
    expect(summary.vendors).toHaveLength(1);
    expect(summary.vendors[0].status).toBe("MATCHED");
    expect(summary.vendors[0].businessRegNo).toBe("110-47-09981");
  });

  it("[UAT-04] 발주 엑셀에 납품처 열(다이아제약/뉴앤뉴)이 있으면 기본 납품처 대신 파일 값을 그대로 사용한다", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("발주");
    ws.addRow(["일자", "요청일", "업체", "품목", "수량", "단가", "사급", "납품처"]);
    ws.addRow(["2026-11-03", "2026-11-10", "노블스", "밀대", 40000, 85, "Y", "다이아제약"]);
    ws.addRow(["2026-11-05", "2026-11-12", "마이픽셀아트", "인클리어 VA 12P 단상자(국내)", 5000, 34.5, "Y", "뉴앤뉴"]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const parsed = await parsePurchaseOrderExcel({
      buffer: buf,
      defaultDeliveryLocation: "코스메카코리아(주)",
      vendors: [],
      items: [],
    });
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].deliveryLocation).toBe("다이아제약");
    expect(parsed.rows[1].deliveryLocation).toBe("뉴앤뉴");
    expect(parsed.rows[0].isConsigned).toBe(true);
  });

  it("[UAT-06] vendorId가 없는 M7 ECOUNT 품목(밀대·12P 단상자)도 발주 엑셀에서 품명으로 정확 매칭된다", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("발주");
    ws.addRow(["일자", "요청일", "업체", "품목", "수량", "단가", "사급", "납품처"]);
    ws.addRow(["2026-11-03", "2026-11-10", "노블스", "밀대", 40000, 85, "Y", "다이아제약"]);
    ws.addRow(["2026-11-05", "2026-11-12", "㈜마이픽셀아트", "인클리어 VA 12P 단상자(국내)", 5000, 34.5, "Y", "뉴앤뉴"]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const parsed = await parsePurchaseOrderExcel({
      buffer: buf,
      defaultDeliveryLocation: "다이아제약",
      vendors: [],
      items: [
        {
          id: "item-wt0002",
          name: "밀대",
          vendorId: null,
          vendorName: null,
          vendorItemCode: null,
          ecountItemCode: "WT0002",
          rawNameAliases: [],
          unit: "EA",
          spec: "EA",
          defaultUnitPrice: null,
          paymentType: "PAID",
        },
        {
          id: "item-sbx12",
          name: "인클리어 VA 12P 단상자(국내)",
          vendorId: null,
          vendorName: null,
          vendorItemCode: null,
          ecountItemCode: "SBX-MKRIA012-01",
          rawNameAliases: [],
          unit: "EA",
          spec: "EA",
          defaultUnitPrice: null,
          paymentType: "PAID",
        },
      ],
    });
    expect(parsed.rows[0].itemId).toBe("item-wt0002");
    expect(parsed.rows[1].itemId).toBe("item-sbx12");
  });

  it("ECOUNT 23열 발주서 입고창고는 납품처(다이아제약·뉴앤뉴·세종)를 제조소 창고코드로 매핑하고 외주처는 기본창고로 폴백한다", () => {
    const manufacturers = [
      { code: "DIA", name: "다이아", ecountWarehouseCode: "W-DIA" },
      { code: "NEWNNEW", name: "뉴앤뉴", ecountWarehouseCode: "W-NN" },
      { code: "SEJONG", name: "세종", ecountWarehouseCode: "W-SJ" },
    ];
    expect(resolveWarehouseCodeFromDeliveryLocation("다이아제약", manufacturers)).toBe("W-DIA");
    expect(resolveWarehouseCodeFromDeliveryLocation("다이아", manufacturers)).toBe("W-DIA");
    expect(resolveWarehouseCodeFromDeliveryLocation("뉴앤뉴", manufacturers)).toBe("W-NN");
    expect(resolveWarehouseCodeFromDeliveryLocation("세종 창고", manufacturers)).toBe("W-SJ");
    expect(resolveWarehouseCodeFromDeliveryLocation("코스메카코리아(주)", manufacturers)).toBeUndefined();
    expect(resolveWarehouseCodeFromDeliveryLocation("", manufacturers)).toBeUndefined();
  });
});
