import type { EcountTemplateSpec } from "../types";

export const ECOUNT_PURCHASE_REPORT_V1: EcountTemplateSpec = {
  version: "ecount-purchase-report-v1",
  name: "ECOUNT 월 구매현황 다운로드 양식 v1",
  columns: [
    {
      field: "purchaseDate",
      label: "일자",
      required: false,
      headerAliases: ["일자", "일자-No.", "구매일자", "전표일자", "거래일자", "날짜"],
    },
    {
      field: "vendorName",
      label: "거래처명",
      required: true,
      headerAliases: ["거래처명", "거래처", "업체명", "공급처명", "구매처"],
    },
    {
      field: "businessRegNo",
      label: "사업자번호",
      required: false,
      headerAliases: ["사업자번호", "사업자등록번호", "거래처코드", "사업자"],
    },
    {
      field: "itemCode",
      label: "품목코드",
      required: false,
      headerAliases: ["품목코드", "품목번호", "자재코드"],
    },
    {
      field: "itemName",
      label: "품목명",
      required: true,
      headerAliases: ["품목명", "품명", "품목명[규격]", "적요", "품목"],
    },
    {
      field: "spec",
      label: "규격",
      required: false,
      headerAliases: ["규격", "단위", "규격명"],
    },
    {
      field: "quantity",
      label: "수량",
      required: true,
      headerAliases: ["수량", "구매수량", "입고수량"],
    },
    {
      field: "unitPrice",
      label: "단가",
      required: true,
      headerAliases: ["단가", "단가(원)", "구매단가"],
    },
    {
      field: "supplyAmount",
      label: "공급가액",
      required: true,
      headerAliases: ["공급가액", "공급가액(원)", "금액", "구매금액"],
    },
    {
      field: "vatAmount",
      label: "부가세",
      required: true,
      headerAliases: ["부가세", "부가세(원)", "세액", "VAT"],
    },
    {
      field: "totalAmount",
      label: "합계",
      required: false,
      headerAliases: ["합계", "합계금액", "금액(원)", "총액", "총금액"],
    },
    {
      field: "remark",
      label: "비고",
      required: false,
      headerAliases: ["비고", "적요", "발주번호", "메모"],
    },
  ],
};
