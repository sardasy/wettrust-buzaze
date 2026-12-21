import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { dec } from "../src/modules/m7/shared/decimal";
import { runMrp } from "../src/modules/m7/mrp/netting";
import { parseEcountStockGrid } from "../src/modules/m7/consumption/stock-import";
import { reconcileThreeWay } from "../src/modules/closing/reconcile";
import { parsePurchaseOrderExcel } from "../src/modules/procurement/excel-import";
import { resolveWarehouseCodeFromDeliveryLocation } from "../src/modules/procurement/ecount-export";
import { writeEcountPurchaseOrderExcel } from "../src/modules/ecount-adapter/writers/purchase-order-writer";
import {
  buildEcountSalesShipmentWorkbook,
  computeSalesPackMetrics,
} from "../src/modules/ecount-adapter/writers/sales-shipment-writer";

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

  it("ECOUNT 23열 발주서 적요는 lineCode가 이미 발주번호로 시작하면 PO번호를 중복 표기하지 않는다", async () => {
    const res = await writeEcountPurchaseOrderExcel({
      rows: [
        {
          orderDate: "2026-11-03",
          sequenceNo: "1",
          poNumber: "PO-XL-20261103-001",
          lineCode: "PO-XL-20261103-001-L01",
          ecountVendorCode: "4248801732",
          vendorName: "㈜노블스",
          requestedDeliveryDate: "2026-11-10",
          warehouseCode: "W-DIA",
          ecountItemCode: "WT0001",
          itemName: "어플리케이터 용기",
          spec: "EA",
          quantity: 100,
          unitPrice: 120,
          supplyAmount: 12000n,
          vatAmount: 1200n,
          taxType: "TAXABLE",
        },
      ],
      config: {
        warehouseCode: "00001",
        managerCode: "SCM01",
        taxableTradeType: "21",
        zeroRatedTradeType: "22",
        decimalUnitPricePolicy: "ROUND_AND_NOTE",
      },
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const ws = wb.worksheets[0];
    const remarkCell = String(ws.getRow(2).getCell(20).value ?? "");
    expect(remarkCell).toBe("PO-XL-20261103-001-L01");
  });

  it("[UAT-05] 3자 대사 시 협력업체 마스터 사업자번호(임시값)와 홈택스 사업자번호가 다르면 EXCEPTION으로 차단한다", () => {
    const fakeVendor = {
      id: "v-1",
      name: "㈜마이픽셀아트",
      legalName: "㈜마이픽셀아트",
      aliases: [],
      businessRegNo: "999-07-41634",
      businessRegNoDigits: "9990741634",
      ecountVendorCode: null,
      taxType: "TAXABLE",
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as unknown as Parameters<typeof reconcileThreeWay>[0]["vendors"][number];

    const summary = reconcileThreeWay({
      vendors: [fakeVendor],
      internalLines: [
        {
          vendorId: "v-1",
          vendorNameRaw: "㈜마이픽셀아트",
          businessRegNoRaw: null,
          supplyAmount: 100000n,
          vatAmount: 10000n,
          totalAmount: 110000n,
        },
      ],
      ecountLines: [
        {
          vendorId: null,
          vendorNameRaw: "㈜마이픽셀아트",
          businessRegNoRaw: "110-47-09981",
          supplyAmount: 100000n,
          vatAmount: 10000n,
          totalAmount: 110000n,
        },
      ],
      hometaxInvoices: [
        {
          vendorId: null,
          vendorNameRaw: "㈜마이픽셀아트",
          businessRegNoRaw: "110-47-09981",
          supplyAmount: 100000n,
          vatAmount: 10000n,
          totalAmount: 110000n,
        },
      ],
    });

    expect(summary.vendors[0].status).toBe("EXCEPTION");
    expect(summary.exceptions.some((e) => e.severity === "ERROR" && e.message.includes("사업자등록번호 불일치"))).toBe(true);
  });

  it("ECOUNT 27열 판매출고는 단가/공급가액/부가세/금액합계 계산·미입력 공란·비고 주문번호·6P/12P CT·PCS 입수를 정확히 반영한다", async () => {
    const m6 = computeSalesPackMetrics({
      itemCode: "MKRIA00601A0",
      itemName: "INCLEAR VA 6P",
      spec: "6PCS",
      qty: 2880,
    });
    const m12 = computeSalesPackMetrics({
      itemCode: "MKRIA01201A0",
      itemName: "INCLEAR VA 12P",
      spec: "12PCS",
      qty: 2304,
    });
    expect(m6).toEqual({ ct: 30, pcs: 17280 });
    expect(m12).toEqual({ ct: 48, pcs: 27648 });

    const bytes = await buildEcountSalesShipmentWorkbook([
      {
        shipDate: "2026-11-25",
        seq: "1",
        customerCode: "4248801732",
        customerName: "㈜노블스",
        warehouseCode: "W-DIA",
        tradeType: "11",
        itemCode: "MKRIA00601A0",
        itemName: "INCLEAR VA 6P",
        qty: 2880,
        unitPrice: 1000,
        ct: m6.ct,
        pcs: m6.pcs,
        lotNo: "LOT-261125-6P",
        memo2: "1차 출하 | novels-23-1212-01 / abc123",
      },
      {
        shipDate: "2026-11-25",
        seq: "2",
        customerCode: "4248801732",
        customerName: "㈜노블스",
        warehouseCode: "W-DIA",
        tradeType: "11",
        itemCode: "MKRIA01201A0",
        itemName: "INCLEAR VA 12P",
        qty: 2304,
        unitPrice: null,
        ct: m12.ct,
        pcs: m12.pcs,
        lotNo: "LOT-261125-12P",
        memo2: "novels-23-1212-01 / def456",
      },
    ]);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const ws = wb.worksheets[0];

    // Row 2 (6P with unitPrice = 1,000)
    const r2 = ws.getRow(2);
    expect(r2.getCell(17).value).toBe(2880); // PACK
    expect(r2.getCell(18).value).toBe(1000); // 단가
    expect(r2.getCell(20).value).toBe(2880000); // 공급가액
    expect(r2.getCell(21).value).toBe(288000); // 부가세 10%
    expect(r2.getCell(22).value).toBe(3168000); // 금액합계 = 공급가액 + 부가세
    expect(r2.getCell(23).value).toBe("1차 출하 | novels-23-1212-01 / abc123"); // 비고
    expect(r2.getCell(24).value).toBe(30); // CT
    expect(r2.getCell(25).value).toBe(17280); // PCS
    expect(r2.getCell(26).value).toBe("LOT-261125-6P"); // UDI코드

    // Row 3 (12P with missing unitPrice -> blanks, NOT 0)
    const r3 = ws.getRow(3);
    expect(r3.getCell(17).value).toBe(2304); // PACK
    expect(r3.getCell(18).value).toBe(""); // 단가 blank
    expect(r3.getCell(20).value).toBe(""); // 공급가액 blank
    expect(r3.getCell(21).value).toBe(""); // 부가세 blank
    expect(r3.getCell(22).value).toBe(""); // 금액합계 blank
    expect(r3.getCell(23).value).toBe("novels-23-1212-01 / def456"); // 비고
    expect(r3.getCell(24).value).toBe(48); // CT
    expect(r3.getCell(25).value).toBe(27648); // PCS
    expect(r3.getCell(26).value).toBe("LOT-261125-12P"); // UDI코드
  });
});
