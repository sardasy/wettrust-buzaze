import ExcelJS from "exceljs";

export interface EcountSalesShipmentRow {
  shipDate: string; // YYYY-MM-DD -> YYYYMMDD
  seq: string; // 최대 4자
  customerCode?: string; // 거래처코드 (최대 30자)
  customerName: string; // 거래처명 (최대 100자)
  picCode?: string; // 담당자
  warehouseCode: string; // 출하창고 (최대 5자/50자)
  tradeType?: string; // 거래유형: 11(부가세 적용) / 12(미적용)
  currency?: string; // 통화코드
  exchangeRate?: number | null; // 환율
  salesRegion?: string; // 판매지역
  isNew?: string; // 신규여부
  etc?: string; // 기타
  shoppingMall?: string; // 쇼핑몰
  itemCode: string; // 품목코드 (최대 20자)
  itemName: string; // 품목명 (최대 100자)
  spec?: string; // 규격 (최대 100자)
  qty: number; // PACK (수량: 정수)
  unit?: string;
  unitPrice?: number; // 단가 (정수)
  foreignSupplyAmount?: number | null; // 외화공급가액
  supplyAmount?: number; // 공급가액 (정수)
  vatAmount?: number; // 부가세 (정수)
  memo: string; // 금액합계(원본 적요, 최대 200자)
  memo2?: string; // 비고(원본 적요1, 최대 100자)
  ct?: number | null; // CT(금액1, 정수)
  pcs?: number | null; // PCS(금액2, 정수)
  lotNo: string; // UDI코드(원본 시리얼/로트, 최대 100자)
  createProdSlip?: "Y" | "N" | ""; // 생산전표생성
}

/**
 * 실제 ECOUNT 웹자료올리기 '판매입력' 27열 표준 헤더 (2026-12-18 검증)
 */
export const ECOUNT_SALES_SHIPMENT_HEADERS = [
  "일자-No.",
  "순번",
  "거래처",
  "거래처명",
  "담당자",
  "출하창고",
  "거래유형",
  "통화",
  "환율",
  "판매지역",
  "신규여부",
  "기타",
  "쇼핑몰",
  "품목코드",
  "품목명",
  "규격",
  "PACK",
  "단가",
  "외화공급가액",
  "공급가액",
  "부가세",
  "금액합계",
  "비고",
  "CT",
  "PCS",
  "UDI코드",
  "생산전표생성",
] as const;

export async function buildEcountSalesShipmentWorkbook(
  rows: EcountSalesShipmentRow[]
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("판매입력");
  ws.addRow([...ECOUNT_SALES_SHIPMENT_HEADERS]);
  ws.getRow(1).font = { bold: true };

  for (const r of rows) {
    const intQty = Math.round(r.qty);
    const unitPrice = Math.round(r.unitPrice ?? 0);
    const supplyAmount = Math.round(r.supplyAmount ?? intQty * unitPrice);
    const vatAmount = Math.round(r.vatAmount ?? (r.tradeType === "12" ? 0 : Math.round(supplyAmount * 0.1)));

    ws.addRow([
      r.shipDate.replace(/-/g, ""),
      r.seq.slice(0, 4),
      (r.customerCode ?? "").slice(0, 30),
      r.customerName.slice(0, 100),
      (r.picCode ?? "").slice(0, 30),
      r.warehouseCode.slice(0, 50),
      r.tradeType ?? "11",
      r.currency ?? "",
      r.exchangeRate ?? "",
      r.salesRegion ?? "",
      r.isNew ?? "",
      r.etc ?? "",
      r.shoppingMall ?? "",
      r.itemCode.slice(0, 20),
      r.itemName.slice(0, 100),
      (r.spec ?? "").slice(0, 100),
      intQty,
      unitPrice,
      r.foreignSupplyAmount ?? "",
      supplyAmount,
      vatAmount,
      r.memo.slice(0, 200),
      (r.memo2 ?? "").slice(0, 100),
      r.ct ?? "",
      r.pcs ?? "",
      (r.lotNo ?? "").slice(0, 100),
      r.createProdSlip ?? "N",
    ]);
  }

  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
