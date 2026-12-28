import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  computePoLineRemainingQty,
  runAllocationBatch,
  summarizeConfirmedAllocationsByVendor,
  writeClosingTagsToPoExcel,
  type AllocatablePoLine,
  type AllocatableStatementLine,
  type UnitConversionRule,
} from "@/modules/allocation";

const DEFAULT_CONVERSIONS: UnitConversionRule[] = [
  {
    vendorKey: "메디트리",
    itemKeyword: "실리콘오일",
    poUnit: "통",
    statementUnit: "kg",
    factor: 18, // 1통 = 18kg
  },
];

describe("ADR-001 Allocation Ledger — 6 Fitness Tests (Nov 2026 Real Fixtures)", () => {
  it("Fitness 1 [확실한 것만 자동 처리]: exact single match -> AUTO; ambiguous multi-PO & unmatched paid -> PROPOSED; free bundled -> AUTO (0 KRW)", () => {
    const poLines: AllocatablePoLine[] = [
      // 좋은상자 Row 218: exact single open PO
      {
        id: "po-218",
        poNumber: "PO-20261028-GOOD",
        lineCode: "L01",
        vendorId: "v-goodbox",
        vendorName: "좋은상자",
        orderDate: "2026-10-28",
        itemId: "item-inclear-cn10",
        itemName: "인클리어 알프레샤 10P(중국)",
        itemCode: "3630080337B3",
        unit: "ea",
        orderQty: 77500,
        unitPrice: 170,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
        sourceClosingTag: null,
      },
      // Ambiguous twin open POs for the exact same item/qty/price
      {
        id: "po-amb-1",
        poNumber: "PO-20261016-MP",
        lineCode: "L01",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        orderDate: "2026-10-16",
        itemId: "item-seal-plain",
        itemName: "웨트러스트봉합스티커(2.5cm)무지",
        unit: "ea",
        orderQty: 90000,
        unitPrice: 8,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
        sourceClosingTag: null,
      },
      {
        id: "po-amb-2",
        poNumber: "PO-20261028-MP",
        lineCode: "L01",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        orderDate: "2026-10-28",
        itemId: "item-seal-plain",
        itemName: "웨트러스트봉합스티커(2.5cm)무지",
        unit: "ea",
        orderQty: 90000,
        unitPrice: 8,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
        sourceClosingTag: null,
      },
    ];

    const statementLines: AllocatableStatementLine[] = [
      // 1) Exact single match -> AUTO
      {
        id: "st-good-1",
        yearMonth: "2026-11",
        vendorId: "v-goodbox",
        vendorName: "좋은상자",
        billingBasis: "DELIVERY",
        itemId: "item-inclear-cn10",
        itemName: "인클리어 알프레샤 10P(중국)",
        itemCode: "3630080337B3",
        unit: "ea",
        billedQty: 77500,
        billedUnitPrice: 170,
        billedSupplyAmount: 13_175_000n,
        paymentType: "PAID",
      },
      // 2) Ambiguous (2 identical open POs) -> MUST be PROPOSED, never AUTO
      {
        id: "st-mp-amb",
        yearMonth: "2026-11",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        billingBasis: "DELIVERY",
        itemId: "item-seal-plain",
        itemName: "웨트러스트봉합스티커(2.5cm)무지",
        unit: "ea",
        billedQty: 90000,
        billedUnitPrice: 8,
        billedSupplyAmount: 720_000n,
        paymentType: "PAID",
      },
      // 3) Unmatched paid line (두원메디텍 잉크: no packaging PO in Excel) -> PROPOSED
      {
        id: "st-doowon-1",
        yearMonth: "2026-11",
        vendorId: "v-doowon",
        vendorName: "두원메디텍",
        billingBasis: "DELIVERY",
        itemName: "잉크",
        unit: "ea",
        billedQty: 1,
        billedUnitPrice: 280000,
        billedSupplyAmount: 280_000n,
        paymentType: "PAID",
      },
      // 4) Free bundled pad (좋은상자 무상 동봉 패드 0원) -> AUTO with 0n
      {
        id: "st-good-free",
        yearMonth: "2026-11",
        vendorId: "v-goodbox",
        vendorName: "좋은상자",
        billingBasis: "DELIVERY",
        itemName: "이너감 모이스처라이징젤 200P 패드-소",
        unit: "ea",
        billedQty: 3000,
        billedUnitPrice: 0,
        billedSupplyAmount: 0n,
        paymentType: "FREE",
      },
    ];

    const res = runAllocationBatch({
      yearMonth: "2026-11",
      statementLines,
      poLines,
      conversionRules: DEFAULT_CONVERSIONS,
    });

    const aGood = res.allocations.find((a) => a.statementLineId === "st-good-1")!;
    expect(aGood.status).toBe("AUTO");
    expect(aGood.poLineId).toBe("po-218");
    expect(res.poRemainingById.get("po-218")).toBe(0);

    const aAmb = res.allocations.find((a) => a.statementLineId === "st-mp-amb")!;
    expect(aAmb.status).toBe("PROPOSED");
    expect(aAmb.reasons).toContain("AMBIGUOUS_MULTIPLE_PO_LINES");

    const aUnmatched = res.allocations.find((a) => a.statementLineId === "st-doowon-1")!;
    expect(aUnmatched.status).toBe("PROPOSED");
    expect(aUnmatched.poLineId).toBeNull();
    expect(aUnmatched.reasons).toContain("UNMATCHED_STATEMENT_LINE");

    const aFree = res.allocations.find((a) => a.statementLineId === "st-good-free")!;
    expect(aFree.status).toBe("AUTO");
    expect(aFree.allocatedSupplyAmount).toBe(0n);
    expect(aFree.reasons).toContain("FREE_BUNDLED_ITEM");
  });

  it("Fitness 2 [발주 줄 단가로 비교]: unit price discrepancy vs PO line routes to PROPOSED with UNIT_PRICE_MISMATCH", () => {
    // 오타종 인클리어 3P 단상자: 기존 단가 111원 발주 vs 명세서 131원 청구 사례
    const poLines: AllocatablePoLine[] = [
      {
        id: "po-otajong-181",
        poNumber: "PO-20261016-OTA",
        lineCode: "L01",
        vendorId: "v-ota",
        vendorName: "오타종패키징퍼시픽",
        orderDate: "2026-10-16",
        itemId: "item-ota-3p",
        itemName: "인클리어 3P 단상자(하나미스이)",
        unit: "ea",
        orderQty: 15000,
        unitPrice: 111, // 발주 단가 111원
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
    ];

    const statementLines: AllocatableStatementLine[] = [
      {
        id: "st-ota-1",
        yearMonth: "2026-11",
        vendorId: "v-ota",
        vendorName: "오타종패키징퍼시픽",
        billingBasis: "DELIVERY",
        itemId: "item-ota-3p",
        itemName: "인클리어 3P 단상자(하나미스이)",
        unit: "ea",
        billedQty: 15000,
        billedUnitPrice: 131, // 명세서 단가 131원 (20원 차이)
        billedSupplyAmount: 1_965_000n,
        paymentType: "PAID",
      },
    ];

    const res = runAllocationBatch({
      yearMonth: "2026-11",
      statementLines,
      poLines,
    });

    expect(res.allocations).toHaveLength(1);
    const alloc = res.allocations[0];
    expect(alloc.status).toBe("PROPOSED");
    expect(alloc.unitPriceMatched).toBe(false);
    expect(alloc.poUnitPriceSnapshot).toBe(111);
    expect(alloc.billedPoUnitPrice).toBe(131);
    expect(alloc.reasons).toContain("UNIT_PRICE_MISMATCH");
  });

  it("Fitness 3 [N:M 분할·합산 배분 및 잔량 종결 공식]: 1 PO -> 2 statements (유림산업 1,920 -> 1,280+640), 1 statement -> 2 POs FIFO, and 청주씨엠씨 8 -> 7.7 + 0.3 잔량종결", () => {
    const poLines: AllocatablePoLine[] = [
      // 유림산업 Row 234: 1 PO line (1,920ea) billed across 2 statement lines (1,280 + 640)
      {
        id: "po-yurim-234",
        poNumber: "PO-20261028-YR",
        lineCode: "L01",
        vendorId: "v-yurim",
        vendorName: "유림산업",
        orderDate: "2026-10-28",
        itemId: "item-ob-1",
        itemName: "웨트러스트 1번공용 아웃박스",
        unit: "ea",
        orderQty: 1920,
        unitPrice: 1322,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
      // 오타종 10P: 2 PO lines (15,000 + 32,000 = 47,000) matched by 1 consolidated statement line (47,000)
      {
        id: "po-ota-182",
        poNumber: "PO-20261016-OTA",
        lineCode: "L02",
        vendorId: "v-ota",
        vendorName: "오타종패키징퍼시픽",
        orderDate: "2026-10-16",
        itemId: "item-ota-10p",
        itemName: "인클리어 10P 단상자(하나미스이)",
        unit: "ea",
        orderQty: 15000,
        unitPrice: 155,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
      {
        id: "po-ota-224",
        poNumber: "PO-20261028-OTA",
        lineCode: "L02",
        vendorId: "v-ota",
        vendorName: "오타종패키징퍼시픽",
        orderDate: "2026-10-28",
        itemId: "item-ota-10p",
        itemName: "인클리어 10P 단상자(하나미스이)",
        unit: "ea",
        orderQty: 32000,
        unitPrice: 155,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
      // 청주씨엠씨 Row 239: 8 R/L ordered -> 7.7 R/L delivered
      {
        id: "po-cmc-239",
        poNumber: "PO-20261102-CMC",
        lineCode: "L02",
        vendorId: "v-cmc",
        vendorName: "청주씨엠씨",
        orderDate: "2026-11-02",
        itemId: "item-medisu-film",
        itemName: "메디수 질 세정기1.7g(70*182*1500m)",
        unit: "R/L",
        orderQty: 8,
        unitPrice: 43000,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
    ];

    const statementLines: AllocatableStatementLine[] = [
      {
        id: "st-yr-1",
        yearMonth: "2026-11",
        vendorId: "v-yurim",
        vendorName: "유림산업",
        billingBasis: "DELIVERY",
        itemId: "item-ob-1",
        itemName: "웨트러스트 1번공용 아웃박스",
        unit: "ea",
        billedQty: 1280,
        billedUnitPrice: 1322,
        billedSupplyAmount: 1_692_160n,
        paymentType: "PAID",
      },
      {
        id: "st-yr-2",
        yearMonth: "2026-11",
        vendorId: "v-yurim",
        vendorName: "유림산업",
        billingBasis: "DELIVERY",
        itemId: "item-ob-1",
        itemName: "웨트러스트 1번공용 아웃박스",
        unit: "ea",
        billedQty: 640,
        billedUnitPrice: 1322,
        billedSupplyAmount: 846_080n,
        paymentType: "PAID",
      },
      {
        id: "st-ota-merged",
        yearMonth: "2026-11",
        vendorId: "v-ota",
        vendorName: "오타종패키징퍼시픽",
        billingBasis: "DELIVERY",
        itemId: "item-ota-10p",
        itemName: "인클리어 10P 단상자(하나미스이)",
        unit: "ea",
        billedQty: 47000,
        billedUnitPrice: 155,
        billedSupplyAmount: 7_285_000n,
        paymentType: "PAID",
      },
      {
        id: "st-cmc-77",
        yearMonth: "2026-11",
        vendorId: "v-cmc",
        vendorName: "청주씨엠씨",
        billingBasis: "DELIVERY",
        itemId: "item-medisu-film",
        itemName: "메디수 질 세정기1.7g(70*182*1500m)",
        unit: "R/L",
        billedQty: 7.7,
        billedUnitPrice: 43000,
        billedSupplyAmount: 331_100n,
        paymentType: "PAID",
      },
    ];

    const res = runAllocationBatch({
      yearMonth: "2026-11",
      statementLines,
      poLines,
    });

    // 1) 유림산업: 2 statement lines (1,280 + 640) -> 1 PO line (1,920)
    // ADR-002 / 조각 1 #2 규칙 변경: 정확히 같은 수량을 먼저 연결하고, 남은 줄의 합이 발주 수량과 같으면
    // 자동 확정(AUTO) 대신 분할 납품 제안(PROPOSED + SPLIT_DELIVERY_PROPOSAL)으로 담당자 확인을 거친다.
    const yrAllocs = res.allocations.filter((a) => a.poLineId === "po-yurim-234");
    expect(yrAllocs).toHaveLength(2);
    expect(yrAllocs.every((a) => a.status === "PROPOSED")).toBe(true);
    expect(yrAllocs.every((a) => a.reasons.includes("SPLIT_DELIVERY_PROPOSAL"))).toBe(true);
    expect(res.poRemainingById.get("po-yurim-234")).toBe(1920);

    // 2) 오타종: 1 statement line -> 2 PO lines FIFO split (15,000 + 32,000)
    const otaAllocs = res.allocations.filter((a) => a.statementLineId === "st-ota-merged");
    expect(otaAllocs).toHaveLength(2);
    expect(otaAllocs[0].poLineId).toBe("po-ota-182");
    expect(otaAllocs[0].poUnitQty).toBe(15000);
    expect(otaAllocs[1].poLineId).toBe("po-ota-224");
    expect(otaAllocs[1].poUnitQty).toBe(32000);
    expect(otaAllocs[0].allocatedSupplyAmount + otaAllocs[1].allocatedSupplyAmount).toBe(7_285_000n);
    expect(res.poRemainingById.get("po-ota-182")).toBe(0);
    expect(res.poRemainingById.get("po-ota-224")).toBe(0);

    // 3) 청주씨엠씨: 8 R/L -> 7.7 R/L + 잔량종결 0.3 R/L -> remaining = 0
    const cmcAlloc = res.allocations.find((a) => a.statementLineId === "st-cmc-77")!;
    expect(cmcAlloc.poLineId).toBe("po-cmc-239");
    expect(cmcAlloc.poUnitQty).toBe(7.7);
    const afterShortageClose = computePoLineRemainingQty({
      orderQty: 8,
      confirmedAllocationsPoQty: 7.7,
      closedShortageQty: 0.3,
    });
    expect(afterShortageClose).toBe(0);
  });

  it("Fitness 4 [단위 환산]: 메디트리 PO 3통 * 2,459,160원 <-> Statement 54kg * 136,620원 (1통=18kg) matches with 0원 diff", () => {
    const poLines: AllocatablePoLine[] = [
      {
        id: "po-meditree-260",
        poNumber: "PO-20261118-MD",
        lineCode: "L01",
        vendorId: "v-meditree",
        vendorName: "메디트리",
        orderDate: "2026-11-18",
        itemId: "item-silicone",
        itemName: "실리콘오일",
        unit: "통",
        orderQty: 3,
        unitPrice: 2_459_160,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
    ];

    const statementLines: AllocatableStatementLine[] = [
      {
        id: "st-meditree-1",
        yearMonth: "2026-11",
        vendorId: "v-meditree",
        vendorName: "메디트리",
        billingBasis: "DELIVERY",
        itemId: "item-silicone",
        itemName: "Liveo™ 360 Medical Fluid 1000cst",
        unit: "kg",
        billedQty: 54,
        billedUnitPrice: 136_620,
        billedSupplyAmount: 7_377_480n,
        paymentType: "PAID",
      },
    ];

    const res = runAllocationBatch({
      yearMonth: "2026-11",
      statementLines,
      poLines,
      conversionRules: DEFAULT_CONVERSIONS,
    });

    expect(res.allocations).toHaveLength(1);
    const alloc = res.allocations[0];
    expect(alloc.status).toBe("AUTO");
    expect(alloc.conversionFactor).toBe(18);
    expect(alloc.statementQty).toBe(54);
    expect(alloc.poUnitQty).toBe(3);
    expect(alloc.billedPoUnitPrice).toBe(2_459_160);
    expect(alloc.unitPriceMatched).toBe(true);
    expect(alloc.allocatedSupplyAmount).toBe(7_377_480n);
    expect(alloc.reasons).toContain("UNIT_CONVERTED_MATCH");
    expect(res.poRemainingById.get("po-meditree-260")).toBe(0);
  });

  it("Fitness 5 [기마감·재청구 탐지 — 마이픽셀아트 사례]: flags duplicate/re-billed line matching only prior-closed 10월마감 PO as ALREADY_CLOSED_PO_REBILL", () => {
    const poLines: AllocatablePoLine[] = [
      // Row 191: already closed in October (10월마감)
      {
        id: "po-mp-191-oct",
        poNumber: "PO-20261016-MP",
        lineCode: "L09",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        orderDate: "2026-10-16",
        itemId: "item-seal-plain",
        itemName: "웨트러스트봉합스티커(2.5cm)무지",
        unit: "ea",
        orderQty: 90000,
        unitPrice: 8,
        priorConfirmedPoQty: 90000,
        closedShortageQty: 0,
        sourceClosingTag: "10월마감",
      },
      // Row 229: open November PO (90,000ea)
      {
        id: "po-mp-229-nov",
        poNumber: "PO-20261028-MP",
        lineCode: "L04",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        orderDate: "2026-10-28",
        itemId: "item-seal-plain",
        itemName: "웨트러스트봉합스티커(2.5cm)무지",
        unit: "ea",
        orderQty: 90000,
        unitPrice: 8,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
        sourceClosingTag: null,
      },
    ];

    const statementLines: AllocatableStatementLine[] = [
      // 1st 90,000 line consumes open Nov PO (Row 229) -> AUTO
      {
        id: "st-mp-nov-valid",
        yearMonth: "2026-11",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        billingBasis: "REBILL",
        itemId: "item-seal-plain",
        itemName: "웨트러스트봉합스티커(2.5cm)무지",
        unit: "ea",
        billedQty: 90000,
        billedUnitPrice: 8,
        billedSupplyAmount: 720_000n,
        paymentType: "PAID",
      },
      // 2nd 90,000 line has no open PO left, only matches closed Oct PO (Row 191) -> PROPOSED + ALREADY_CLOSED_PO_REBILL
      {
        id: "st-mp-rebill-suspect",
        yearMonth: "2026-11",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        billingBasis: "REBILL",
        itemId: "item-seal-plain",
        itemName: "봉합스티커(기존)",
        unit: "ea",
        billedQty: 90000,
        billedUnitPrice: 8,
        billedSupplyAmount: 720_000n,
        paymentType: "PAID",
      },
    ];

    const res = runAllocationBatch({
      yearMonth: "2026-11",
      statementLines,
      poLines,
    });

    const first = res.allocations.find((a) => a.statementLineId === "st-mp-nov-valid")!;
    expect(first.status).toBe("AUTO");
    expect(first.poLineId).toBe("po-mp-229-nov");

    const second = res.allocations.find((a) => a.statementLineId === "st-mp-rebill-suspect")!;
    expect(second.status).toBe("PROPOSED");
    expect(second.poLineId).toBe("po-mp-191-oct");
    expect(second.reasons).toContain("ALREADY_CLOSED_PO_REBILL");
  });

  it("Fitness 6 [거래처별 청구 기준 분기 + 확정 배분 합계 + 엑셀 역기입]: 씨엔엠테크 USAGE basis, closing confirmed-only aggregation, and cumulative Excel D열 tag writeback", async () => {
    const poLines: AllocatablePoLine[] = [
      {
        id: "po-cnm-245",
        poNumber: "PO-20261031-CNM",
        lineCode: "L01",
        vendorId: "v-cnm",
        vendorName: "씨엔엠테크",
        orderDate: "2026-10-31",
        itemId: "item-cnm-17g",
        itemName: "1.7g 용기세트",
        unit: "ea",
        orderQty: 340000,
        unitPrice: 65,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
        sourceSheetName: "Sheet1 (2)",
        sourceRowNumber: 11,
      },
    ];

    // 씨엔엠테크: 완제품 생산 투입량(사용량) 기준 백색 282,240 + 핑크 183,690 = 465,930개 청구 (30,285,450원 공급가액, VAT 포함 33,313,995원)
    const statementLines: AllocatableStatementLine[] = [
      {
        id: "st-cnm-white",
        yearMonth: "2026-11",
        vendorId: "v-cnm",
        vendorName: "씨엔엠테크",
        billingBasis: "USAGE",
        itemId: "item-cnm-17g",
        itemName: "용기 세트(1.7g용 백색)",
        unit: "ea",
        billedQty: 282240,
        billedUnitPrice: 65,
        billedSupplyAmount: 18_345_600n,
        paymentType: "PAID",
      },
      {
        id: "st-cnm-pink",
        yearMonth: "2026-11",
        vendorId: "v-cnm",
        vendorName: "씨엔엠테크",
        billingBasis: "USAGE",
        itemId: "item-cnm-17g",
        itemName: "용기 세트(1.7g용 핑크)",
        unit: "ea",
        billedQty: 183690,
        billedUnitPrice: 65,
        billedSupplyAmount: 11_939_850n,
        paymentType: "PAID",
      },
    ];

    const res = runAllocationBatch({
      yearMonth: "2026-11",
      statementLines,
      poLines,
    });

    expect(res.allocations).toHaveLength(2);
    expect(res.allocations.every((a) => a.reasons.includes("USAGE_BASIS_CANDIDATE"))).toBe(true);
    expect(res.allocations.every((a) => a.status === "PROPOSED")).toBe(true);

    // Before human confirmation: closing summary ignores PROPOSED -> 0원
    const beforeConfirm = summarizeConfirmedAllocationsByVendor(
      res.allocations.map((a) => ({
        ...a,
        vendorId: "v-cnm",
        vendorName: "씨엔엠테크",
        taxType: "TAXABLE" as const,
      }))
    );
    expect(beforeConfirm).toHaveLength(0);

    // After human confirms both USAGE rows -> closing summary equals exact Nov 2026 CNM total: 33,313,995 KRW
    const afterConfirm = summarizeConfirmedAllocationsByVendor(
      res.allocations.map((a) => ({
        ...a,
        status: "CONFIRMED" as const,
        vendorId: "v-cnm",
        vendorName: "씨엔엠테크",
        taxType: "TAXABLE" as const,
      }))
    );
    expect(afterConfirm).toHaveLength(1);
    expect(afterConfirm[0].supplyAmount).toBe(30_285_450n);
    expect(afterConfirm[0].vatAmount).toBe(3_028_545n);
    expect(afterConfirm[0].totalAmount).toBe(33_313_995n);

    // Excel Write-Back: stamps D11 with "11월마감" while preserving row 11 formula in P11
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Sheet1 (2)");
    ws.getRow(10).values = [
      null,
      null,
      null,
      null,
      "일자",
      "요청일",
      "입고일",
      "입고수량",
      "업체",
      "품목",
      "품목코드",
      "규격",
      "내용",
      "수량",
      "단가",
      "금액",
    ];
    ws.getRow(11).values = [
      null,
      null,
      null,
      null,
      "10/31/2026",
      "11/16/2026",
      null,
      null,
      "씨엔엠테크",
      "1.7g 용기세트",
      null,
      null,
      null,
      340000,
      65,
      { formula: "N11*O11", result: 22100000 },
    ];
    const origBuf = Buffer.from(await wb.xlsx.writeBuffer());

    const outBuf = await writeClosingTagsToPoExcel({
      buffer: origBuf,
      yearMonth: "2026-11",
      tagWritebacks: [
        {
          sheetName: "Sheet1 (2)",
          rowNumber: 11,
          tagText: "11월마감",
        },
      ],
      reviewRows: [
        {
          vendorName: "씨엔엠테크",
          itemName: "용기 세트(1.7g용 백색/핑크)",
          billedQty: 465930,
          billedSupplyAmount: 30_285_450n,
          status: "CONFIRMED",
          reasons: "USAGE_BASIS_CANDIDATE",
        },
      ],
    });

    const reloaded = new ExcelJS.Workbook();
    await reloaded.xlsx.load(
      outBuf.buffer.slice(outBuf.byteOffset, outBuf.byteOffset + outBuf.byteLength) as ArrayBuffer
    );
    const sheet = reloaded.getWorksheet("Sheet1 (2)")!;
    expect(sheet.getRow(11).getCell(4).value).toBe("11월마감");
    const p11 = sheet.getRow(11).getCell(16).value as { formula?: string };
    expect(p11.formula).toBe("N11*O11");
    expect(reloaded.getWorksheet("배분검토_2026-11")).toBeDefined();
  });
});
