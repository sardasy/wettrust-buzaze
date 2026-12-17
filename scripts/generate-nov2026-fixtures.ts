import ExcelJS from "exceljs";
import fs from "fs";
import path from "path";

export interface NovLine {
  vendor: string;
  bizNo: string;
  category: string;
  itemName: string;
  rawItemName?: string;
  spec: string;
  quantity: number;
  unitPrice: number;
  zeroRated?: boolean;
  paymentType?: "PAID" | "FREE";
  note?: string;
}

export const NOV_2026_LINES: NovLine[] = [
  // 1. 비타네이쳐 (영세율) — 6,291,456
  {
    vendor: "비타네이쳐",
    bizNo: "593-87-00352",
    category: "상품",
    itemName: "하나미수이 히카리비타세럼 15ml",
    spec: "ea",
    quantity: 3072,
    unitPrice: 2048,
    zeroRated: true,
  },
  // 2. 두원메디텍 — 831,600
  {
    vendor: "두원메디텍",
    bizNo: "403-81-21843",
    category: "부자재",
    itemName: "잉크희석제",
    spec: "ea",
    quantity: 6,
    unitPrice: 55000,
  },
  {
    vendor: "두원메디텍",
    bizNo: "403-81-21843",
    category: "부자재",
    itemName: "잉크",
    spec: "ea",
    quantity: 1,
    unitPrice: 280000,
  },
  {
    vendor: "두원메디텍",
    bizNo: "403-81-21843",
    category: "부자재",
    itemName: "포장날인기 전용 먹지",
    spec: "ea",
    quantity: 10,
    unitPrice: 14600,
  },
  // 3. 마이픽셀아트 — 15,011,700
  {
    vendor: "마이픽셀아트",
    bizNo: "110-47-09981",
    category: "부자재",
    itemName: "인클리어2.9g설명서",
    spec: "ea",
    quantity: 49000,
    unitPrice: 65,
  },
  {
    vendor: "마이픽셀아트",
    bizNo: "110-47-09981",
    category: "부자재",
    itemName: "인클리어10p 중국용스티커",
    spec: "ea",
    quantity: 81000,
    unitPrice: 19,
  },
  {
    vendor: "마이픽셀아트",
    bizNo: "110-47-09981",
    category: "부자재",
    itemName: "인클리어 공용 설명서 (중문) 간체(4차)",
    spec: "ea",
    quantity: 74000,
    unitPrice: 65,
  },
  {
    vendor: "마이픽셀아트",
    bizNo: "110-47-09981",
    category: "부자재",
    itemName: "웨트러스트봉합스티커(2.5cm)무지",
    spec: "ea",
    quantity: 90000,
    unitPrice: 8,
  },
  {
    vendor: "마이픽셀아트",
    bizNo: "110-47-09981",
    category: "부자재",
    itemName: "인클리어봉합스티커2.5cm(공용)",
    spec: "ea",
    quantity: 90000,
    unitPrice: 8,
  },
  {
    vendor: "마이픽셀아트",
    bizNo: "110-47-09981",
    category: "부자재",
    itemName: "봉합스티커(4cm)",
    spec: "ea",
    quantity: 60000,
    unitPrice: 13,
  },
  {
    vendor: "마이픽셀아트",
    bizNo: "110-47-09981",
    category: "부자재",
    itemName: "A4 백지 (천안)",
    spec: "ea",
    quantity: 4000,
    unitPrice: 15,
    note: "다이야제약 송부용",
  },
  {
    vendor: "마이픽셀아트",
    bizNo: "110-47-09981",
    category: "부자재",
    itemName: "이너수 설명서",
    spec: "ea",
    quantity: 11500,
    unitPrice: 34.5,
  },
  {
    vendor: "마이픽셀아트",
    bizNo: "110-47-09981",
    category: "부자재",
    itemName: "메디수 설명서",
    spec: "ea",
    quantity: 2500,
    unitPrice: 34.5,
  },
  {
    vendor: "마이픽셀아트",
    bizNo: "110-47-09981",
    category: "부자재",
    itemName: "봉합스티커(기존)",
    spec: "ea",
    quantity: 90000,
    unitPrice: 8,
  },
  {
    vendor: "마이픽셀아트",
    bizNo: "110-47-09981",
    category: "부자재",
    itemName: "웨트러스트봉합스티커(2.5cm)",
    spec: "ea",
    quantity: 30000,
    unitPrice: 8,
    note: "다이야제약 송부용",
  },
  {
    vendor: "마이픽셀아트",
    bizNo: "110-47-09981",
    category: "부자재",
    itemName: "봉합스티커(4cm)",
    spec: "ea",
    quantity: 30000,
    unitPrice: 13,
    note: "다이야제약 송부용",
  },
  // 4. 메디트리 — 8,115,228
  {
    vendor: "메디트리",
    bizNo: "452-88-00567",
    category: "소모품",
    itemName: "Liveo™ 360 Medical Fluid 1000cst",
    spec: "ea",
    quantity: 54,
    unitPrice: 136620,
    note: "18kg * 3통 = 54kg",
  },
  // 5. 서경테크칼 — 1,881,000
  {
    vendor: "서경테크칼",
    bizNo: "307-81-34851",
    category: "부자재",
    itemName: "대용량 용기 세트",
    spec: "ea",
    quantity: 30000,
    unitPrice: 57,
  },
  // 6. 씨엔엠테크 — 33,313,995
  {
    vendor: "씨엔엠테크",
    bizNo: "312-86-37608",
    category: "부자재",
    itemName: "용기 세트(1.7g용 백색)",
    spec: "ea",
    quantity: 282240,
    unitPrice: 65,
    note: "완제품",
  },
  {
    vendor: "씨엔엠테크",
    bizNo: "312-86-37608",
    category: "부자재",
    itemName: "용기 세트(1.7g용 핑크)",
    spec: "ea",
    quantity: 183690,
    unitPrice: 65,
    note: "완제품",
  },
  // 7. 오타종패키징퍼시픽 — 15,974,750
  {
    vendor: "오타종\n패키징퍼시픽",
    bizNo: "317-81-18784",
    category: "부자재",
    itemName: "인클리어 10P 단상자(하나미스이)",
    spec: "ea",
    quantity: 15000,
    unitPrice: 155,
  },
  {
    vendor: "오타종\n패키징퍼시픽",
    bizNo: "317-81-18784",
    category: "부자재",
    itemName: "인클리어 3P 단상자(하나미스이)",
    spec: "ea",
    quantity: 15000,
    unitPrice: 131,
  },
  {
    vendor: "오타종\n패키징퍼시픽",
    bizNo: "317-81-18784",
    category: "부자재",
    itemName: "인클리어 3P 단상자(하나미스이)",
    spec: "ea",
    quantity: 47500,
    unitPrice: 111,
  },
  {
    vendor: "오타종\n패키징퍼시픽",
    bizNo: "317-81-18784",
    category: "부자재",
    itemName: "인클리어 10P 단상자(하나미스이)",
    spec: "ea",
    quantity: 32000,
    unitPrice: 155,
  },
  // 8. 유림산업 — 3,447,488
  {
    vendor: "유림산업",
    bizNo: "125-18-28146",
    category: "부자재",
    itemName: "웨트러스트 1번공용 아웃박스",
    spec: "ea",
    quantity: 1280,
    unitPrice: 1322,
  },
  {
    vendor: "유림산업",
    bizNo: "125-18-28146",
    category: "부자재",
    itemName: "웨트러스트 1번공용 아웃박스",
    spec: "ea",
    quantity: 320,
    unitPrice: 1322,
    note: "다이야제약 송부용",
  },
  {
    vendor: "유림산업",
    bizNo: "125-18-28146",
    category: "부자재",
    itemName: "웨트러스트 1번 패드(공용)",
    spec: "ea",
    quantity: 960,
    unitPrice: 180,
    note: "다이야제약 송부용",
  },
  {
    vendor: "유림산업",
    bizNo: "125-18-28146",
    category: "부자재",
    itemName: "웨트러스트 1번공용 아웃박스",
    spec: "ea",
    quantity: 640,
    unitPrice: 1322,
  },
  // 9. 좋은상자 — 47,735,875 (유상 16행 + 무상 동봉 패드 6행 = 22행)
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "이너감 모이스처라이징젤 200P",
    spec: "ea",
    quantity: 3000,
    unitPrice: 1100,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "이너감 모이스처라이징젤 200P 패드-소",
    spec: "ea",
    quantity: 3000,
    unitPrice: 0,
    paymentType: "FREE",
    note: "무상 동봉 패드",
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "이너감 모이스처라이징젤 200P 패드-대",
    rawItemName: "이너감 모이스처라이징젤 200P패드-대",
    spec: "ea",
    quantity: 3000,
    unitPrice: 0,
    paymentType: "FREE",
    note: "무상 동봉 패드",
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "레인보우23 워밍 3P 중문 카토너용",
    rawItemName: "레인보우23 워밍 3P 중문 카터너용 사급",
    spec: "ea",
    quantity: 23000,
    unitPrice: 125,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "레인보우23 에이징 3P 중문 카토너용",
    rawItemName: "레인보우23 에이징 3P 중문 카토너용 사급",
    spec: "ea",
    quantity: 7000,
    unitPrice: 125,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "레인보우23 플레인 3P 중문 카토너용",
    rawItemName: "레인보우23 플레인 3P 중문 카토너용 사급",
    spec: "ea",
    quantity: 7000,
    unitPrice: 125,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "인클리어 알프레샤 10P(중국)",
    rawItemName: "인클리어 알프레샤 10P(중국)-3630080337B3",
    spec: "ea",
    quantity: 77500,
    unitPrice: 170,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "케어젤리 공용인박스 무인쇄",
    rawItemName: "케어젤리 공용인박스 무인쇄- 3630020237C1",
    spec: "ea",
    quantity: 7000,
    unitPrice: 295,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "케어젤리 공용인박스",
    rawItemName: "케어젤리 공용인박스-3630060447D2",
    spec: "ea",
    quantity: 20300,
    unitPrice: 325,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "이너감 멀티케어에센스젤 60 리뉴얼 베트남",
    rawItemName: "이너감 멀티케어에센스젤 60 리뉴얼 베트남 -3630041057A0",
    spec: "ea",
    quantity: 15800,
    unitPrice: 365,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "이너감 모이스처라이징젤120P 패드(소)",
    spec: "ea",
    quantity: 2500,
    unitPrice: 0,
    paymentType: "FREE",
    note: "무상 동봉 패드",
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "이너감 모이스처라이징젤120P 패드(대)",
    spec: "ea",
    quantity: 2500,
    unitPrice: 0,
    paymentType: "FREE",
    note: "무상 동봉 패드",
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "이너감 모이스처라이징젤 120P리뉴얼 베트남",
    spec: "ea",
    quantity: 2500,
    unitPrice: 760,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "Pro 30 하나미스이 중국",
    spec: "ea",
    quantity: 2450,
    unitPrice: 290,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "Pro 120 하나미스이",
    spec: "ea",
    quantity: 1000,
    unitPrice: 760,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "Pro 120 하나미스이 패드 대",
    spec: "ea",
    quantity: 1000,
    unitPrice: 0,
    paymentType: "FREE",
    note: "무상 동봉 패드",
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "Pro 120 하나미스이 패드 소",
    spec: "ea",
    quantity: 1000,
    unitPrice: 0,
    paymentType: "FREE",
    note: "무상 동봉 패드",
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "닥터에디션 페미퓨어 이너케어",
    spec: "ea",
    quantity: 5600,
    unitPrice: 170,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "이너수 8P",
    rawItemName: "이너수 8P -3630020787A0",
    spec: "ea",
    quantity: 5600,
    unitPrice: 185,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "인클리어 2.9g 2p(걸이형)",
    rawItemName: "인클리어 2.9g 2p(걸이형)-3630080627A1",
    spec: "ea",
    quantity: 2650,
    unitPrice: 135,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "메디수 (병원용) 3p",
    rawItemName: "메디수 3p 병원용 -3630020907B2",
    spec: "ea",
    quantity: 10100,
    unitPrice: 145,
  },
  {
    vendor: "좋은상자",
    bizNo: "137-86-21602",
    category: "부자재",
    itemName: "메디수 (병원용) 12p",
    rawItemName: "메디수 (병원용) 12p - 3630020917B2",
    spec: "ea",
    quantity: 2800,
    unitPrice: 245,
  },
  // 10. 청주씨엠씨 — 6,352,390
  {
    vendor: "청주씨엠씨",
    bizNo: "317-81-21687",
    category: "부자재",
    itemName: "인클리어(하나미수이)(70*182*1500m)",
    spec: "ea",
    quantity: 120,
    unitPrice: 43000,
  },
  {
    vendor: "청주씨엠씨",
    bizNo: "317-81-21687",
    category: "부자재",
    itemName: "메디수 질 세정기1.7g(70*182*1500m)",
    spec: "ea",
    quantity: 7.7,
    unitPrice: 43000,
  },
  {
    vendor: "청주씨엠씨",
    bizNo: "317-81-21687",
    category: "부자재",
    itemName: "닥터에디션 페미퓨어 이너케어(70*182*1500)",
    spec: "ea",
    quantity: 6.6,
    unitPrice: 43000,
  },
];

export const NOV_2026_HOMETAX_INVOICES = [
  {
    issueDate: "2026-11-30",
    approvalNo: "20261130-10261203-57836783",
    supplierBizNo: "593-87-00352",
    supplierName: "비타네이쳐 주식회사",
    buyerBizNo: "144-81-24408",
    buyerAddress: "경기도 성남시 분당구 정자일로 27,401호(금곡동,코오롱더프라우드아파트)",
    itemName: "히카리 하나미수이 비타세럼",
    supplyAmount: 6291456,
    vatAmount: 0,
    totalAmount: 6291456,
    taxType: "영세율 전자세금계산서",
  },
  {
    issueDate: "2026-11-10",
    approvalNo: "20261110-10261110-36709093",
    supplierBizNo: "403-81-21843",
    supplierName: "(주)두원메디텍",
    buyerBizNo: "144-81-24408",
    buyerAddress: "경기도 성남시 분당구 판교로25번길 6-6 1층 (운중동)",
    itemName: "희석제외 / 잉크",
    supplyAmount: 756000,
    vatAmount: 75600,
    totalAmount: 831600,
    taxType: "일반 전자세금계산서",
  },
  {
    issueDate: "2026-11-30",
    approvalNo: "20261130-10261208-63245094",
    supplierBizNo: "110-47-09981",
    supplierName: "마이픽셀아트",
    buyerBizNo: "144-81-24408",
    buyerAddress: "경기도 성남시 분당구 판교로25번길 6-6, 1층",
    itemName: "설명서 외",
    supplyAmount: 13647000,
    vatAmount: 1364700,
    totalAmount: 15011700,
    taxType: "일반 전자세금계산서",
  },
  {
    issueDate: "2026-11-30",
    approvalNo: "20261130-41000096-62500273",
    supplierBizNo: "452-88-00567",
    supplierName: "주식회사 메디트리",
    buyerBizNo: "144-81-24408",
    buyerAddress: "경기 성남시 분당구 판교로25번길 6-6 1층",
    itemName: "360 1000CST (18KG/PAIL)",
    supplyAmount: 7377480,
    vatAmount: 737748,
    totalAmount: 8115228,
    taxType: "일반 전자세금계산서",
  },
  {
    issueDate: "2026-11-30",
    approvalNo: "2026113041000026zzztljv3",
    supplierBizNo: "307-81-34851",
    supplierName: "(주)서경테크칼",
    buyerBizNo: "144-81-24408",
    buyerAddress: "경기도 성남시 분당구 판교로25번길 6-6 (운중동) 1층",
    itemName: "대용량 용기 셋트",
    supplyAmount: 1710000,
    vatAmount: 171000,
    totalAmount: 1881000,
    taxType: "일반 전자세금계산서",
  },
  {
    issueDate: "2026-11-30",
    approvalNo: "2026113041000026zzztlvhl",
    supplierBizNo: "312-86-37608",
    supplierName: "씨엔엠테크주식회사",
    buyerBizNo: "144-81-24408",
    buyerAddress: "경기도 성남시 분당구 판교로25번길 6-6, 1층",
    itemName: "일반용기 백색 외",
    supplyAmount: 30285450,
    vatAmount: 3028545,
    totalAmount: 33313995,
    taxType: "일반 전자세금계산서",
  },
  {
    issueDate: "2026-11-30",
    approvalNo: "202611304200003911271100",
    supplierBizNo: "317-81-18784",
    supplierName: "㈜오타종패키징퍼시픽",
    buyerBizNo: "144-81-24408",
    buyerAddress: "경기도 성남시 분당구 정자일로27, 401호(금곡동, 코오롱더프라우아파트)",
    itemName: "인클리어 10P 단상자(하나미스이) 외 총4건",
    supplyAmount: 14522500,
    vatAmount: 1452250,
    totalAmount: 15974750,
    taxType: "일반 전자세금계산서",
  },
  {
    issueDate: "2026-11-30",
    approvalNo: "2026113041000008000cnb9i",
    supplierBizNo: "125-18-28146",
    supplierName: "유림산업",
    buyerBizNo: "144-81-24408",
    buyerAddress: "경기도 성남시 분당구 정자일로 27.401호(금곡동.코오롱더프라우아파트",
    itemName: "웨트러스1번패드외-박스대금",
    supplyAmount: 3134080,
    vatAmount: 313408,
    totalAmount: 3447488,
    taxType: "일반 전자세금계산서",
  },
  {
    issueDate: "2026-11-30",
    approvalNo: "20261130-41000016-65006156",
    supplierBizNo: "137-86-21602",
    supplierName: "주식회사 좋은상자",
    buyerBizNo: "144-81-24408",
    buyerAddress: "경기도 성남시 분당구 판교로25번길 6-6, 1층",
    itemName: "이너감 모이스처라이징젤 200P 외",
    supplyAmount: 43396250,
    vatAmount: 4339625,
    totalAmount: 47735875,
    taxType: "일반 전자세금계산서",
  },
  {
    issueDate: "2026-11-30",
    approvalNo: "20261130-10261130-51185651",
    supplierBizNo: "317-81-21687",
    supplierName: "(주) 청주씨엠씨",
    buyerBizNo: "144-81-24408",
    buyerAddress: "경기도 성남시 분당구 판교로25번길 6-6(운중동), 1층",
    itemName: "인클리어(하나미스이/일본)외 포장지",
    supplyAmount: 5774900,
    vatAmount: 577490,
    totalAmount: 6352390,
    taxType: "일반 전자세금계산서",
  },
];

export async function generateNov2026Fixtures(outDir: string) {
  fs.mkdirSync(outDir, { recursive: true });

  // 1) ECOUNT 월 구매현황 Excel
  const ecountWb = new ExcelJS.Workbook();
  const ecountWs = ecountWb.addWorksheet("구매현황");
  ecountWs.addRow(["ECOUNT 월 구매현황 (2026년 11월)"]);
  ecountWs.addRow([]);
  ecountWs.addRow([
    "일자",
    "거래처명",
    "사업자번호",
    "품목코드",
    "품목명",
    "규격",
    "수량",
    "단가",
    "공급가액",
    "부가세",
    "합계",
    "비고",
  ]);
  NOV_2026_LINES.forEach((l, idx) => {
    const supply = Math.round(l.quantity * l.unitPrice);
    const vat = l.zeroRated ? 0 : Math.round(supply * 0.1);
    const total = supply + vat;
    ecountWs.addRow([
      "2026-11-30",
      l.vendor.replace(/\n/g, ""),
      l.bizNo,
      `EC-${String(idx + 1).padStart(4, "0")}`,
      l.itemName,
      l.spec,
      l.quantity,
      l.unitPrice,
      supply,
      vat,
      total,
      l.note ?? "",
    ]);
  });
  await ecountWb.xlsx.writeFile(
    path.join(outDir, "ecount-purchase-2026-11.xlsx")
  );

  // 2) 홈택스 매입 전자세금계산서 Excel
  const hometaxWb = new ExcelJS.Workbook();
  const hometaxWs = hometaxWb.addWorksheet("매입전자세금계산서");
  hometaxWs.addRow(["국세청 홈택스 매입 전자세금계산서 목록 (2026-11)"]);
  hometaxWs.addRow([]);
  hometaxWs.addRow([
    "작성일자",
    "승인번호",
    "공급자사업자등록번호",
    "상호",
    "공급받는자사업자등록번호",
    "공급받는자주소",
    "품목명",
    "공급가액",
    "세액",
    "합계금액",
    "전자세금계산서종류",
  ]);
  for (const inv of NOV_2026_HOMETAX_INVOICES) {
    hometaxWs.addRow([
      inv.issueDate,
      inv.approvalNo,
      inv.supplierBizNo,
      inv.supplierName,
      inv.buyerBizNo,
      inv.buyerAddress,
      inv.itemName,
      inv.supplyAmount,
      inv.vatAmount,
      inv.totalAmount,
      inv.taxType,
    ]);
  }
  await hometaxWb.xlsx.writeFile(
    path.join(outDir, "hometax-purchase-2026-11.xlsx")
  );

  // 3) 내부 매입 부자재 리스트 Excel (11월 세부_ 양식)
  const internalWb = new ExcelJS.Workbook();
  const internalWs = internalWb.addWorksheet("11월 세부_");
  internalWs.getCell("B3").value = "■2026년 11월 매입 부자재 리스트";
  internalWs.getRow(5).values = [
    undefined,
    "업체명",
    "구분",
    "품명",
    "규격",
    "수량",
    "단가(원)",
    "공급가액(원)",
    "부가세(원)",
    "금액(원)",
    "비고",
    "유·무상",
  ];
  let r = 6;
  let lastVendor = "";
  for (const l of NOV_2026_LINES) {
    const supply = Math.round(l.quantity * l.unitPrice);
    const vat = l.zeroRated ? 0 : Math.round(supply * 0.1);
    const total = supply + vat;
    internalWs.getRow(r).values = [
      undefined,
      l.vendor === lastVendor ? "" : l.vendor,
      l.category,
      l.itemName,
      l.spec,
      l.quantity,
      l.unitPrice,
      supply,
      vat,
      total,
      l.note ?? "",
      l.paymentType === "FREE" ? "무상" : "유상",
    ];
    lastVendor = l.vendor;
    r++;
  }
  await internalWb.xlsx.writeFile(
    path.join(outDir, "internal-list-2026-11.xlsx")
  );
}

if (require.main === module) {
  const outDir = path.resolve(process.cwd(), "fixtures/2026-11");
  generateNov2026Fixtures(outDir)
    .then(() => console.log(`[fixtures] Generated 2026-11 fixtures in ${outDir}`))
    .catch((err) => {
      console.error("[fixtures] Error:", err);
      process.exit(1);
    });
}
