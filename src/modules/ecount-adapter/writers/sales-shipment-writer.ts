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
  unitPrice?: number | null; // 단가 (정수, 미입력 시 공란)
  foreignSupplyAmount?: number | null; // 외화공급가액
  supplyAmount?: number | null; // 공급가액 (정수, 단가 미입력 시 공란)
  vatAmount?: number | null; // 부가세 (정수, 단가 미입력 시 공란)
  totalAmount?: number | null; // 금액합계 (공급가액+부가세, 단가 미입력 시 공란)
  memo?: string; // (레거시 호환)
  memo2?: string; // 비고 (기존 비고 + 주문번호/해시, 최대 100자)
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

export function computeSalesPackMetrics(params: {
  itemCode: string;
  itemName: string;
  spec?: string | null;
  qty: number;
  bomBaseQty?: number | null;
}): { ct: number | null; pcs: number | null } {
  const haystack = `${params.spec ?? ""} ${params.itemName}`;
  const pcsMatch = haystack.match(/(\d+)\s*(?:pcs|p)\b/i);
  let pcsPerEa: number | null = pcsMatch ? Number(pcsMatch[1]) : null;
  if (!pcsPerEa) {
    if (/006\d{2}/i.test(params.itemCode)) pcsPerEa = 6;
    else if (/012\d{2}/i.test(params.itemCode)) pcsPerEa = 12;
    else if (/003\d{2}/i.test(params.itemCode)) pcsPerEa = 3;
  }

  let eaPerCt: number | null = null;
  if (pcsPerEa === 6) eaPerCt = 96;
  else if (pcsPerEa === 12) eaPerCt = 48;
  else if (params.bomBaseQty && params.bomBaseQty > 0) eaPerCt = params.bomBaseQty;

  // 실제 ECOUNT 판매입력 X열(CT=금액1)은 '정수 최대 15자리, 소수 최대 0자리' 규칙이므로 정수로 산출
  const ct =
    eaPerCt && eaPerCt > 0 ? Math.round(params.qty / eaPerCt) : null;
  const pcs =
    pcsPerEa && pcsPerEa > 0 ? Math.round(params.qty * pcsPerEa) : null;

  return { ct, pcs };
}

export async function buildEcountSalesShipmentWorkbook(
  rows: EcountSalesShipmentRow[]
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("판매입력");
  ws.addRow([...ECOUNT_SALES_SHIPMENT_HEADERS]);
  ws.getRow(1).font = { bold: true };

  for (const r of rows) {
    const intQty = Math.round(r.qty);
    const hasUnitPrice =
      r.unitPrice !== null &&
      r.unitPrice !== undefined &&
      Number.isFinite(r.unitPrice);
    const unitPrice = hasUnitPrice ? Math.round(r.unitPrice!) : "";
    const supplyAmount = hasUnitPrice
      ? Math.round(r.supplyAmount ?? intQty * (unitPrice as number))
      : "";
    const vatAmount = hasUnitPrice
      ? Math.round(
          r.vatAmount ??
            (r.tradeType === "12"
              ? 0
              : Math.round((supplyAmount as number) * 0.1))
        )
      : "";
    const totalAmount = hasUnitPrice
      ? Math.round(r.totalAmount ?? (supplyAmount as number) + (vatAmount as number))
      : "";
    const remark = (r.memo2 ?? r.memo ?? "").slice(0, 100);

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
      totalAmount,
      remark,
      r.ct ?? "",
      r.pcs ?? "",
      (r.lotNo ?? "").slice(0, 100),
      r.createProdSlip ?? "N",
    ]);
  }

  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
