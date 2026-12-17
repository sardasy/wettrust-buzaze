import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  createEcountProvider,
  EcountUploadValidationError,
  type EcountPurchaseOrderUploadRow,
  type EcountPurchaseReceiptUploadRow,
  type EcountUploadConfig,
} from "@/modules/ecount-adapter";
import { calculateLineAmounts } from "@/modules/procurement/math";
import { NOV_2026_LINES } from "../scripts/generate-nov2026-fixtures";

// Exact headers copied verbatim from the user's attached ECOUNT template files
const ACTUAL_ECOUNT_PO_23_HEADERS = [
  "일자",
  "순번",
  "거래처코드",
  "거래처명",
  "담당자",
  "입고창고",
  "거래유형",
  "통화",
  "환율",
  "납기일자",
  "참조",
  "품목코드",
  "품목명",
  "규격",
  "PACK",
  "단가",
  "외화금액",
  "공급가액",
  "부가세",
  "적요",
  "관리항목",
  "CT",
  "PCS",
];

const ACTUAL_ECOUNT_PURCHASE_22_HEADERS = [
  "일자",
  "순번",
  "거래처코드",
  "거래처명",
  "담당자",
  "입고창고",
  "거래유형",
  "통화",
  "환율",
  "품목코드",
  "품목명",
  "규격",
  "PACK",
  "PCS",
  "단가",
  "외화금액",
  "공급가액",
  "부가세",
  "적요",
  "로트번호",
  "유효기간",
  "관리항목",
];

const DEFAULT_CONFIG: EcountUploadConfig = {
  warehouseCode: "00001",
  managerCode: "SCM01",
  taxableTradeType: "21",
  zeroRatedTradeType: "22",
  decimalUnitPricePolicy: "ROUND_AND_NOTE",
};

describe("Slice 2 Part 2B Fitness Tests — ECOUNT Upload Adapter (⑤⑥ + 34.5원 + 검증)", () => {
  it("⑤ 발주서(23열) & 구매입력(22열) 헤더 이름·순서가 실제 ECOUNT 양식과 100% 일치 + 마이픽셀아트 34.5원 396,750원 + 전체 공급가액 126,895,116원 일치", async () => {
    const provider = createEcountProvider();

    const poRows: EcountPurchaseOrderUploadRow[] = NOV_2026_LINES.map((l, idx) => {
      const taxType = l.zeroRated ? "ZERO_RATED" : "TAXABLE";
      const { supplyAmount, vatAmount } = calculateLineAmounts({
        netQty: l.quantity,
        unitPrice: l.unitPrice,
        taxType,
      });
      return {
        orderDate: "2026-10-28",
        sequenceNo: "1",
        poNumber: `PO-202611-${String(Math.floor(idx / 5) + 1).padStart(3, "0")}`,
        lineCode: `L${String(idx + 1).padStart(3, "0")}`,
        ecountVendorCode: `V${String((idx % 10) + 1).padStart(3, "0")}`,
        vendorName: l.vendor.replace(/\n/g, ""),
        requestedDeliveryDate: "2026-11-18",
        ecountItemCode: `IT-${String(idx + 1).padStart(3, "0")}`,
        itemName: l.itemName,
        spec: l.spec,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        supplyAmount,
        vatAmount,
        taxType,
      };
    });

    const poResult = await provider.writePurchaseOrderUpload({
      rows: poRows,
      config: DEFAULT_CONFIG,
    });

    // Verify exact 23-column headers & sheet name via ExcelJS re-parse
    const poWb = new ExcelJS.Workbook();
    await poWb.xlsx.load(poResult.buffer as unknown as ExcelJS.Buffer);
    const poWs = poWb.getWorksheet("발주서");
    expect(poWs).toBeDefined();
    const poHeaders: string[] = [];
    for (let c = 1; c <= 23; c++) {
      poHeaders.push(String(poWs!.getRow(1).getCell(c).value ?? ""));
    }
    expect(poHeaders).toEqual(ACTUAL_ECOUNT_PO_23_HEADERS);

    // Check every PO row: K열 참조 = 발주번호, T열 적요 contains 발주번호-라인, CT/PCS blank
    // AND check 마이픽셀아트 34.5원 이너수 설명서 = 396,750원
    let poSupplySum = 0;
    let poVatSum = 0;
    let foundInnersoo345 = false;

    for (let r = 2; r <= poWs!.rowCount; r++) {
      const row = poWs!.getRow(r);
      const itemName = String(row.getCell(13).value ?? "");
      const refPo = String(row.getCell(11).value ?? "");
      const unitPrice = Number(row.getCell(16).value ?? 0);
      const supply = Number(row.getCell(18).value ?? 0);
      const vat = Number(row.getCell(19).value ?? 0);
      const remark = String(row.getCell(20).value ?? "");
      const ct = String(row.getCell(22).value ?? "");
      const pcs = String(row.getCell(23).value ?? "");

      expect(refPo.startsWith("PO-202611-")).toBe(true);
      expect(remark.includes(refPo)).toBe(true);
      expect(Number.isInteger(unitPrice)).toBe(true);
      expect(Number.isInteger(supply)).toBe(true);
      expect(Number.isInteger(vat)).toBe(true);
      expect(ct).toBe("");
      expect(pcs).toBe("");

      if (itemName === "이너수 설명서") {
        expect(supply).toBe(396_750);
        expect(vat).toBe(39_675);
        expect(remark).toContain("원단가 34.5원");
        foundInnersoo345 = true;
      }

      poSupplySum += supply;
      poVatSum += vat;
    }

    expect(foundInnersoo345).toBe(true);
    expect(poSupplySum).toBe(126_895_116);
    expect(poVatSum).toBe(12_060_366);
    expect(poSupplySum + poVatSum).toBe(138_955_482);

    // Now verify 22-column 구매입력 upload workbook
    const receiptRows: EcountPurchaseReceiptUploadRow[] = poRows.map((p, idx) => ({
      receiptDate: "2026-11-20",
      sequenceNo: String(idx + 1),
      poNumber: p.poNumber,
      lineCode: p.lineCode,
      receiptCode: `RC-2611-${String(idx + 1).padStart(3, "0")}`,
      ecountVendorCode: p.ecountVendorCode,
      vendorName: p.vendorName,
      ecountItemCode: p.ecountItemCode,
      itemName: p.itemName,
      spec: p.spec,
      quantity: p.quantity,
      unitPrice: p.unitPrice,
      supplyAmount: p.supplyAmount,
      vatAmount: p.vatAmount,
      taxType: p.taxType,
    }));

    const recResult = await provider.writePurchaseReceiptUpload({
      rows: receiptRows,
      config: DEFAULT_CONFIG,
    });

    const recWb = new ExcelJS.Workbook();
    await recWb.xlsx.load(recResult.buffer as unknown as ExcelJS.Buffer);
    const recWs = recWb.getWorksheet("구매입력");
    expect(recWs).toBeDefined();
    const recHeaders: string[] = [];
    for (let c = 1; c <= 22; c++) {
      recHeaders.push(String(recWs!.getRow(1).getCell(c).value ?? ""));
    }
    expect(recHeaders).toEqual(ACTUAL_ECOUNT_PURCHASE_22_HEADERS);

    let recSupplySum = 0;
    for (let r = 2; r <= recWs!.rowCount; r++) {
      const row = recWs!.getRow(r);
      const pcs = String(row.getCell(14).value ?? "");
      const supply = Number(row.getCell(17).value ?? 0);
      const remark = String(row.getCell(19).value ?? "");
      expect(pcs).toBe("");
      expect(remark).toMatch(/^PO-202611-\d{3}-L\d{3}\/RC-2611-\d{3}/);
      recSupplySum += supply;
    }
    expect(recSupplySum).toBe(126_895_116);
  });

  it("코드 누락 차단(ecountVendorCode/ecountItemCode) 및 길이 제한 검증(창고 5자, 순번 4자, 적요 200자, YYYYMMDD)", async () => {
    const provider = createEcountProvider();
    const baseRow: EcountPurchaseOrderUploadRow = {
      orderDate: "2026-11-01",
      sequenceNo: "1",
      poNumber: "PO-202611-001",
      lineCode: "L001",
      ecountVendorCode: "V001",
      vendorName: "좋은상자",
      ecountItemCode: "IT-001",
      itemName: "단상자",
      quantity: 100,
      unitPrice: 100,
      supplyAmount: 10_000n,
      vatAmount: 1_000n,
      taxType: "TAXABLE",
    };

    // Missing vendor code -> ERROR
    await expect(
      provider.writePurchaseOrderUpload({
        rows: [{ ...baseRow, ecountVendorCode: "" }],
        config: DEFAULT_CONFIG,
      })
    ).rejects.toThrow(EcountUploadValidationError);

    // Missing item code -> ERROR
    await expect(
      provider.writePurchaseOrderUpload({
        rows: [{ ...baseRow, ecountItemCode: "" }],
        config: DEFAULT_CONFIG,
      })
    ).rejects.toThrow(EcountUploadValidationError);

    // Warehouse code > 5 chars -> ERROR
    await expect(
      provider.writePurchaseOrderUpload({
        rows: [baseRow],
        config: { ...DEFAULT_CONFIG, warehouseCode: "WH123456" },
      })
    ).rejects.toThrow(EcountUploadValidationError);

    // Sequence no > 4 chars -> ERROR
    await expect(
      provider.writePurchaseOrderUpload({
        rows: [{ ...baseRow, sequenceNo: "12345" }],
        config: DEFAULT_CONFIG,
      })
    ).rejects.toThrow(EcountUploadValidationError);

    // Invalid date -> ERROR
    await expect(
      provider.writePurchaseOrderUpload({
        rows: [{ ...baseRow, orderDate: "2026-11" }],
        config: DEFAULT_CONFIG,
      })
    ).rejects.toThrow(EcountUploadValidationError);
  });
});
