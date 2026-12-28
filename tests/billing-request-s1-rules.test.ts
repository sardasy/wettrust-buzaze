import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  runAllocationBatch,
  type AllocatablePoLine,
  type AllocatableStatementLine,
  type UnitConversionRule,
  type VendorItemAliasEntry,
} from "@/modules/allocation";
import { parseStatementExcel } from "@/modules/statement";

const SILICONE_CONVERSIONS: UnitConversionRule[] = [
  {
    vendorKey: "메디트리",
    itemKeyword: "실리콘오일",
    poUnit: "통",
    statementUnit: "kg",
    factor: 18,
  },
];

describe("조각 1. 연결 규칙 (ADR-002 결정 4 · 스펙 5장 기준 1~7 · 4장 불변)", () => {
  it("ADR-002 결정 4: 같은 업체 환산단가·수량 1:1 유일 미마감 발주는 품명이 달라도 AUTO (QTY_PRICE_UNIQUE)", () => {
    const poLines: AllocatablePoLine[] = [
      {
        id: "po-diff-name",
        poNumber: "PO-20261101-A",
        lineCode: "L01",
        vendorId: "v-a",
        vendorName: "알파포장",
        orderDate: "2026-11-01",
        itemId: null,
        itemName: "인클리어 알프레샤 10P 단상자(수출)",
        unit: "ea",
        orderQty: 12000,
        unitPrice: 145,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
    ];

    const statementLines: AllocatableStatementLine[] = [
      {
        id: "st-diff-name",
        yearMonth: "2026-11",
        vendorId: "v-a",
        vendorName: "알파포장",
        billingBasis: "DELIVERY",
        itemId: null,
        itemName: "수출용 10개입 케이스",
        unit: "ea",
        billedQty: 12000,
        billedUnitPrice: 145,
        billedSupplyAmount: 1_740_000n,
        paymentType: "PAID",
      },
    ];

    const res = runAllocationBatch({ yearMonth: "2026-11", statementLines, poLines });
    expect(res.allocations).toHaveLength(1);
    expect(res.allocations[0].status).toBe("AUTO");
    expect(res.allocations[0].poLineId).toBe("po-diff-name");
    expect(res.allocations[0].reasons).toContain("QTY_PRICE_UNIQUE");
  });

  it("ADR-002 결정 4: 두 줄의 품목 기준정보(itemId)가 서로 다르면 수량·단가가 같아도 PROPOSED", () => {
    const poLines: AllocatablePoLine[] = [
      {
        id: "po-item-1",
        poNumber: "PO-20261101-B",
        lineCode: "L01",
        vendorId: "v-b",
        vendorName: "베타포장",
        orderDate: "2026-11-01",
        itemId: "item-master-A",
        itemName: "품목A",
        unit: "ea",
        orderQty: 5000,
        unitPrice: 200,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
    ];

    const statementLines: AllocatableStatementLine[] = [
      {
        id: "st-item-2",
        yearMonth: "2026-11",
        vendorId: "v-b",
        vendorName: "베타포장",
        billingBasis: "DELIVERY",
        itemId: "item-master-B",
        itemName: "품목B",
        unit: "ea",
        billedQty: 5000,
        billedUnitPrice: 200,
        billedSupplyAmount: 1_000_000n,
        paymentType: "PAID",
      },
    ];

    const res = runAllocationBatch({ yearMonth: "2026-11", statementLines, poLines });
    expect(res.allocations).toHaveLength(1);
    expect(res.allocations[0].status).toBe("PROPOSED");
    expect(res.allocations[0].reasons).not.toContain("QTY_PRICE_UNIQUE");
  });

  it("ADR-002 결정 4: 단가가 1원이라도 다르면 AUTO 금지, 초과 청구도 PROPOSED", () => {
    const poLines: AllocatablePoLine[] = [
      {
        id: "po-price-1",
        poNumber: "PO-20261101-C",
        lineCode: "L01",
        vendorId: "v-c",
        vendorName: "감마포장",
        orderDate: "2026-11-01",
        itemId: "item-c1",
        itemName: "단상자 C1",
        unit: "ea",
        orderQty: 1000,
        unitPrice: 100,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
      {
        id: "po-over-1",
        poNumber: "PO-20261101-C",
        lineCode: "L02",
        vendorId: "v-c",
        vendorName: "감마포장",
        orderDate: "2026-11-01",
        itemId: "item-c2",
        itemName: "단상자 C2",
        unit: "ea",
        orderQty: 1000,
        unitPrice: 200,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
    ];

    const statementLines: AllocatableStatementLine[] = [
      {
        id: "st-price-1won",
        yearMonth: "2026-11",
        vendorId: "v-c",
        vendorName: "감마포장",
        billingBasis: "DELIVERY",
        itemId: "item-c1",
        itemName: "단상자 C1",
        unit: "ea",
        billedQty: 1000,
        billedUnitPrice: 101,
        billedSupplyAmount: 101_000n,
        paymentType: "PAID",
      },
      {
        id: "st-over-qty",
        yearMonth: "2026-11",
        vendorId: "v-c",
        vendorName: "감마포장",
        billingBasis: "DELIVERY",
        itemId: "item-c2",
        itemName: "단상자 C2",
        unit: "ea",
        billedQty: 1050,
        billedUnitPrice: 200,
        billedSupplyAmount: 210_000n,
        paymentType: "PAID",
      },
    ];

    const res = runAllocationBatch({ yearMonth: "2026-11", statementLines, poLines });
    const aPrice = res.allocations.find((a) => a.statementLineId === "st-price-1won")!;
    expect(aPrice.status).toBe("PROPOSED");
    expect(aPrice.reasons).toContain("UNIT_PRICE_MISMATCH");

    const aOver = res.allocations.find((a) => a.statementLineId === "st-over-qty")!;
    expect(aOver.status).toBe("PROPOSED");
    expect(aOver.reasons).toContain("YIELD_OR_PARTIAL_VARIANCE");
  });

  it("기준 3 & 4장 불변: 봉합스티커(기존) 90,000개는 절대 AUTO가 아니며 191행(10월마감) 중복 의심 후보 표시", () => {
    const poLines: AllocatablePoLine[] = [
      {
        id: "po-row-191",
        poNumber: "PO-20261016-MP",
        lineCode: "L09",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        orderDate: "2026-10-16",
        itemId: null,
        itemName: "웨트러스트봉합스티커(2.5cm)무지",
        unit: "ea",
        orderQty: 90000,
        unitPrice: 8,
        priorConfirmedPoQty: 90000,
        closedShortageQty: 0,
        sourceClosingTag: "10월마감",
        sourceRowNumber: 191,
      },
      {
        id: "po-row-229",
        poNumber: "PO-20261028-MP",
        lineCode: "L04",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        orderDate: "2026-10-28",
        itemId: null,
        itemName: "웨트러스트봉합스티커(2.5cm)무지",
        unit: "ea",
        orderQty: 90000,
        unitPrice: 8,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
        sourceClosingTag: null,
        sourceRowNumber: 229,
      },
      {
        id: "po-row-230",
        poNumber: "PO-20261028-MP",
        lineCode: "L05",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        orderDate: "2026-10-28",
        itemId: null,
        itemName: "웨트러스트봉합스티커(2.5cm)인쇄",
        unit: "ea",
        orderQty: 90000,
        unitPrice: 8,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
        sourceClosingTag: null,
        sourceRowNumber: 230,
      },
    ];

    // 3 identical qty/price lines for 2 open POs -> all 3 ambiguous / duplicate suspect; NONE may be AUTO!
    const statementLines: AllocatableStatementLine[] = [
      {
        id: "st-mp-13",
        yearMonth: "2026-11",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        billingBasis: "REBILL",
        itemName: "봉합스티커(무지)",
        unit: "ea",
        billedQty: 90000,
        billedUnitPrice: 8,
        billedSupplyAmount: 720_000n,
        paymentType: "PAID",
      },
      {
        id: "st-mp-14",
        yearMonth: "2026-11",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        billingBasis: "REBILL",
        itemName: "봉합스티커(신규)",
        unit: "ea",
        billedQty: 90000,
        billedUnitPrice: 8,
        billedSupplyAmount: 720_000n,
        paymentType: "PAID",
      },
      {
        id: "st-mp-15-old",
        yearMonth: "2026-11",
        vendorId: "v-mp",
        vendorName: "마이픽셀아트",
        billingBasis: "REBILL",
        itemName: "봉합스티커(기존)",
        unit: "ea",
        billedQty: 90000,
        billedUnitPrice: 8,
        billedSupplyAmount: 720_000n,
        paymentType: "PAID",
      },
    ];

    const res = runAllocationBatch({ yearMonth: "2026-11", statementLines, poLines });
    const oldSeal = res.allocations.find((a) => a.statementLineId === "st-mp-15-old")!;
    expect(oldSeal.status).toBe("PROPOSED");
    expect(oldSeal.status).not.toBe("AUTO");
    // Even if open POs are already consumed in another run, closed PO 191 must be flagged as duplicate suspect
    const resOnlyClosed = runAllocationBatch({
      yearMonth: "2026-11",
      statementLines: [statementLines[2]],
      poLines: [poLines[0]],
    });
    expect(resOnlyClosed.allocations[0].status).toBe("PROPOSED");
    expect(resOnlyClosed.allocations[0].poLineId).toBe("po-row-191");
    expect(resOnlyClosed.allocations[0].reasons).toContain("ALREADY_CLOSED_PO_REBILL");
  });

  it("기준 4: 정확히 같은 수량 먼저 연결 후, 1,280 + 640 = 발주 1,920 분할 납품 제안(PROPOSED) 및 54kg = 3통(AUTO)", () => {
    const poLines: AllocatablePoLine[] = [
      {
        id: "po-yr-exact",
        poNumber: "PO-20261028-YR",
        lineCode: "L01",
        vendorId: "v-yr",
        vendorName: "유림산업",
        orderDate: "2026-10-28",
        itemName: "아웃박스 2번",
        unit: "ea",
        orderQty: 1000,
        unitPrice: 1322,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
      {
        id: "po-yr-1920",
        poNumber: "PO-20261028-YR",
        lineCode: "L02",
        vendorId: "v-yr",
        vendorName: "유림산업",
        orderDate: "2026-10-28",
        itemName: "웨트러스트 1번공용 아웃박스",
        unit: "ea",
        orderQty: 1920,
        unitPrice: 1322,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
      {
        id: "po-mt-3drum",
        poNumber: "PO-20261118-MT",
        lineCode: "L01",
        vendorId: "v-mt",
        vendorName: "메디트리",
        orderDate: "2026-11-18",
        itemName: "실리콘오일",
        unit: "통",
        orderQty: 3,
        unitPrice: 2_459_160,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
    ];

    const statementLines: AllocatableStatementLine[] = [
      // Split lines placed BEFORE exact line to prove exact-qty runs first
      {
        id: "st-yr-1280",
        yearMonth: "2026-11",
        vendorId: "v-yr",
        vendorName: "유림산업",
        billingBasis: "DELIVERY",
        itemName: "1번공용 박스",
        unit: "ea",
        billedQty: 1280,
        billedUnitPrice: 1322,
        billedSupplyAmount: 1_692_160n,
        paymentType: "PAID",
      },
      {
        id: "st-yr-640",
        yearMonth: "2026-11",
        vendorId: "v-yr",
        vendorName: "유림산업",
        billingBasis: "DELIVERY",
        itemName: "1번공용 박스",
        unit: "ea",
        billedQty: 640,
        billedUnitPrice: 1322,
        billedSupplyAmount: 846_080n,
        paymentType: "PAID",
      },
      {
        id: "st-yr-1000",
        yearMonth: "2026-11",
        vendorId: "v-yr",
        vendorName: "유림산업",
        billingBasis: "DELIVERY",
        itemName: "2번 박스",
        unit: "ea",
        billedQty: 1000,
        billedUnitPrice: 1322,
        billedSupplyAmount: 1_322_000n,
        paymentType: "PAID",
      },
      {
        id: "st-mt-54kg",
        yearMonth: "2026-11",
        vendorId: "v-mt",
        vendorName: "메디트리",
        billingBasis: "DELIVERY",
        itemName: "Liveo 360 Medical Fluid 1000cst",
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
      conversionRules: SILICONE_CONVERSIONS,
    });

    const aExact = res.allocations.find((a) => a.statementLineId === "st-yr-1000")!;
    expect(aExact.status).toBe("AUTO");
    expect(aExact.poLineId).toBe("po-yr-exact");

    const a1280 = res.allocations.find((a) => a.statementLineId === "st-yr-1280")!;
    const a640 = res.allocations.find((a) => a.statementLineId === "st-yr-640")!;
    expect(a1280.poLineId).toBe("po-yr-1920");
    expect(a640.poLineId).toBe("po-yr-1920");
    expect(a1280.status).toBe("PROPOSED");
    expect(a640.status).toBe("PROPOSED");
    expect(a1280.reasons).toContain("SPLIT_DELIVERY_PROPOSAL");
    expect(a640.reasons).toContain("SPLIT_DELIVERY_PROPOSAL");

    const aMt = res.allocations.find((a) => a.statementLineId === "st-mt-54kg")!;
    expect(aMt.status).toBe("AUTO");
    expect(aMt.poLineId).toBe("po-mt-3drum");
    expect(aMt.poUnitQty).toBe(3);
    expect(aMt.reasons).toContain("UNIT_CONVERTED_MATCH");
  });

  it("기준 5: 필름 120 / 7.7 / 6.6롤은 정답 행 연결 + 남은 8 / 0.3 / 1.4롤 종료·유지 선택 전 확인 필요(PROPOSED)", () => {
    const poLines: AllocatablePoLine[] = [
      {
        id: "po-film-128",
        poNumber: "PO-20261102-CMC",
        lineCode: "L01",
        vendorId: "v-cmc",
        vendorName: "청주씨엠씨",
        orderDate: "2026-11-02",
        itemName: "인클리어 필름 A(1500m)",
        unit: "R/L",
        orderQty: 128,
        unitPrice: 41000,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
      {
        id: "po-film-8a",
        poNumber: "PO-20261102-CMC",
        lineCode: "L02",
        vendorId: "v-cmc",
        vendorName: "청주씨엠씨",
        orderDate: "2026-11-02",
        itemName: "메디수 질 세정기 필름(1500m)",
        unit: "R/L",
        orderQty: 8,
        unitPrice: 43000,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
      {
        id: "po-film-8b",
        poNumber: "PO-20261102-CMC",
        lineCode: "L03",
        vendorId: "v-cmc",
        vendorName: "청주씨엠씨",
        orderDate: "2026-11-02",
        itemName: "이너감 필름 B(1500m)",
        unit: "R/L",
        orderQty: 8,
        unitPrice: 45000,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
    ];

    const statementLines: AllocatableStatementLine[] = [
      {
        id: "st-film-120",
        yearMonth: "2026-11",
        vendorId: "v-cmc",
        vendorName: "청주씨엠씨",
        billingBasis: "DELIVERY",
        itemName: "인클리어 필름 A",
        unit: "R/L",
        billedQty: 120,
        billedUnitPrice: 41000,
        billedSupplyAmount: 4_920_000n,
        paymentType: "PAID",
      },
      {
        id: "st-film-77",
        yearMonth: "2026-11",
        vendorId: "v-cmc",
        vendorName: "청주씨엠씨",
        billingBasis: "DELIVERY",
        itemName: "메디수 필름",
        unit: "R/L",
        billedQty: 7.7,
        billedUnitPrice: 43000,
        billedSupplyAmount: 331_100n,
        paymentType: "PAID",
      },
      {
        id: "st-film-66",
        yearMonth: "2026-11",
        vendorId: "v-cmc",
        vendorName: "청주씨엠씨",
        billingBasis: "DELIVERY",
        itemName: "이너감 필름 B",
        unit: "R/L",
        billedQty: 6.6,
        billedUnitPrice: 45000,
        billedSupplyAmount: 297_000n,
        paymentType: "PAID",
      },
    ];

    const res = runAllocationBatch({ yearMonth: "2026-11", statementLines, poLines });
    const a120 = res.allocations.find((a) => a.statementLineId === "st-film-120")!;
    const a77 = res.allocations.find((a) => a.statementLineId === "st-film-77")!;
    const a66 = res.allocations.find((a) => a.statementLineId === "st-film-66")!;

    expect(a120.poLineId).toBe("po-film-128");
    expect(a77.poLineId).toBe("po-film-8a");
    expect(a66.poLineId).toBe("po-film-8b");

    for (const a of [a120, a77, a66]) {
      expect(a.status).toBe("PROPOSED");
      expect(a.reasons).toContain("REMAINING_QTY_DECISION_NEEDED");
    }
  });

  it("기준 6: USAGE(씨엔엠테크 30,285,450원) · PASS_THROUGH(두원메디텍 756,000원) · GOODS(비타네이쳐 6,291,456원)는 발주 없음 오류 없이 기준 금액 확인", () => {
    const statementLines: AllocatableStatementLine[] = [
      {
        id: "st-cnm",
        yearMonth: "2026-11",
        vendorId: "v-cnm",
        vendorName: "씨엔엠테크",
        billingBasis: "USAGE",
        itemName: "1.7g 용기세트 사용량 마감",
        unit: "ea",
        billedQty: 465930,
        billedUnitPrice: 65,
        billedSupplyAmount: 30_285_450n,
        paymentType: "PAID",
      },
      {
        id: "st-doowon",
        yearMonth: "2026-11",
        vendorId: "v-doowon",
        vendorName: "두원메디텍",
        billingBasis: "PASS_THROUGH",
        itemName: "외주 잉크·부자재 하위 증빙",
        unit: "ea",
        billedQty: 1,
        billedUnitPrice: 756000,
        billedSupplyAmount: 756_000n,
        paymentType: "PAID",
      },
      {
        id: "st-vita",
        yearMonth: "2026-11",
        vendorId: "v-vita",
        vendorName: "비타네이쳐",
        billingBasis: "GOODS",
        itemName: "완제 상품 매입",
        unit: "ea",
        billedQty: 1000,
        billedUnitPrice: 6291.456,
        billedSupplyAmount: 6_291_456n,
        paymentType: "PAID",
      },
    ];

    const res = runAllocationBatch({ yearMonth: "2026-11", statementLines, poLines: [] });
    expect(res.allocations).toHaveLength(3);
    for (const a of res.allocations) {
      expect(a.status).toBe("PROPOSED");
      expect(a.poLineId).toBeNull();
      expect(a.reasons).toContain("BASIS_AMOUNT_CHECK");
      expect(a.reasons).not.toContain("UNMATCHED_STATEMENT_LINE");
    }
    const cnm = res.allocations.find((a) => a.statementLineId === "st-cnm")!;
    expect(cnm.reasons).toContain("USAGE_BASIS_CANDIDATE");
  });

  it("기준 7: 단가 공란 6줄 13,000개는 0원/무상 AUTO로 처리하지 않고 BLANK_UNIT_PRICE 확인 필요(PROPOSED)", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("2026년 11월 세부내역");
    ws.addRow(["업체명", "품명", "규격", "수량", "단가", "공급가액", "부가세", "합계"]);
    const blankRows = [
      ["좋은상자", "패드-소 A", "ea", 3000, null, null, null, null],
      ["좋은상자", "패드-소 B", "ea", 2000, null, null, null, null],
      ["좋은상자", "패드-중 A", "ea", 2500, null, null, null, null],
      ["좋은상자", "패드-중 B", "ea", 1500, null, null, null, null],
      ["좋은상자", "패드-대 A", "ea", 2000, null, null, null, null],
      ["좋은상자", "패드-대 B", "ea", 2000, null, null, null, null],
    ];
    for (const r of blankRows) ws.addRow(r);
    const buf = Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);

    const parsed = await parseStatementExcel({ buffer: buf, yearMonth: "2026-11" });
    expect(parsed.rows).toHaveLength(6);
    expect(parsed.rows.reduce((s, r) => s + r.billedQty, 0)).toBe(13000);
    for (const r of parsed.rows) {
      expect(r.unitPriceBlank).toBe(true);
      expect(r.paymentTypeExplicit).toBe(false);
      expect(r.paymentType).toBe("PAID");
    }

    const statementLines: AllocatableStatementLine[] = parsed.rows.map((r, i) => ({
      id: `st-blank-${i}`,
      yearMonth: "2026-11",
      vendorId: "v-goodbox",
      vendorName: r.vendorNameRaw,
      billingBasis: "DELIVERY",
      itemName: r.rawItemName,
      unit: r.unit,
      billedQty: r.billedQty,
      billedUnitPrice: r.billedUnitPrice,
      billedSupplyAmount: r.billedSupplyAmount,
      paymentType: r.paymentType,
      unitPriceBlank: r.unitPriceBlank,
      paymentTypeExplicit: r.paymentTypeExplicit,
    }));

    const res = runAllocationBatch({ yearMonth: "2026-11", statementLines, poLines: [] });
    expect(res.allocations).toHaveLength(6);
    for (const a of res.allocations) {
      expect(a.status).toBe("PROPOSED");
      expect(a.reasons).toContain("BLANK_UNIT_PRICE");
      expect(a.reasons).not.toContain("FREE_BUNDLED_ITEM");
    }
  });

  it("조각 1 #4: 학습된 업체별 품명 별칭(vendorAliases)이 있으면 다음 달 매칭에 활용된다", () => {
    const poLines: AllocatablePoLine[] = [
      {
        id: "po-alias-1",
        poNumber: "PO-20261201-A",
        lineCode: "L01",
        vendorId: "v-a",
        vendorName: "알파포장",
        orderDate: "2026-12-01",
        itemName: "인클리어 일본 10P 단상자",
        unit: "ea",
        orderQty: 10000,
        unitPrice: 150,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
      {
        id: "po-alias-2",
        poNumber: "PO-20261201-A",
        lineCode: "L02",
        vendorId: "v-a",
        vendorName: "알파포장",
        orderDate: "2026-12-01",
        itemName: "인클리어 중국 10P 단상자",
        unit: "ea",
        orderQty: 10000,
        unitPrice: 150,
        priorConfirmedPoQty: 0,
        closedShortageQty: 0,
      },
    ];

    const statementLines: AllocatableStatementLine[] = [
      {
        id: "st-alias-jp",
        yearMonth: "2026-12",
        vendorId: "v-a",
        vendorName: "알파포장",
        billingBasis: "DELIVERY",
        itemName: "JP-10P-BOX",
        rawItemName: "JP-10P-BOX",
        unit: "ea",
        billedQty: 10000,
        billedUnitPrice: 150,
        billedSupplyAmount: 1_500_000n,
        paymentType: "PAID",
      },
    ];

    const vendorAliases: VendorItemAliasEntry[] = [
      {
        vendorId: "v-a",
        statementName: "JP-10P-BOX",
        poItemName: "인클리어 일본 10P 단상자",
      },
    ];

    const res = runAllocationBatch({
      yearMonth: "2026-12",
      statementLines,
      poLines,
      vendorAliases,
    });
    expect(res.allocations).toHaveLength(1);
    expect(res.allocations[0].status).toBe("AUTO");
    expect(res.allocations[0].poLineId).toBe("po-alias-1");
  });
});
