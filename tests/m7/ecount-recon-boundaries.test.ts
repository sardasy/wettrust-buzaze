import { describe, expect, it } from "vitest";
import {
  aggregateShipmentsByLot,
  parseEcountSalesGridWithMeta,
  reconcileShipmentVsEcountSales,
  type ShipmentLineReconTarget,
} from "@/modules/m7/ecount-recon";
import { normalizeLotNo } from "@/modules/m7/release";

/**
 * WP-07 경계 사례 표 형태 테스트 (6개 핵심 엣지 케이스 + P1-1~P2-6 고정)
 */
describe("WP-07 판매전표 파서·대사·집계 경계 사례 표 테스트", () => {
  const baseShipment = (
    overrides: Partial<ShipmentLineReconTarget> = {}
  ): ShipmentLineReconTarget => ({
    shipmentLineId: "sl-1",
    batchId: "b-1",
    manufacturerCode: "DIA",
    shipDate: "2026-12-21",
    customerCode: "4248801732",
    customerName: "㈜노블스",
    itemCode: "MKRIA00601A0",
    itemName: "INCLEAR VA 6P",
    lotNo: "A-1",
    shippedQty: 100,
    exportCount: 1,
    traceKeys: ["SCM:PO-1:A-1:key001"],
    expectedByTraceKey: {
      "SCM:PO-1:A-1:key001": {
        supplyAmount: 100_000n,
        vatAmount: 10_000n,
        totalAmount: 110_000n,
      },
    },
    expectedSupply: 100_000n,
    expectedVat: 10_000n,
    expectedTotal: 110_000n,
    ...overrides,
  });

  it("1. 파일 안에 같은 전표 행(일자-No.+순번 동일)이 두 번 있을 때 중복 1건을 제거한다 (P1-3)", () => {
    const grid = [
      ["일자-No.", "순번", "거래처", "거래처명", "품목코드", "PACK", "단가", "외화공급가액", "공급가액", "부가세", "금액합계", "UDI코드", "비고"],
      ["2026/12/21-1", "1", "4248801732", "㈜노블스", "MKRIA00601A0", 100, 1000, 75, 100000, 10000, 110000, "A-1", "SCM:PO-1:A-1:key001"],
      ["2026/12/21-1", "1", "4248801732", "㈜노블스", "MKRIA00601A0", 100, 1000, 75, 100000, 10000, 110000, "A-1", "SCM:PO-1:A-1:key001"],
    ];
    const parsed = parseEcountSalesGridWithMeta(grid);
    expect(parsed.rows.length).toBe(1);
    expect(parsed.duplicateRowsSkipped).toBe(1);
    // P1-4: 외화공급가액(75)이 아니라 원화 공급가액(100000)을 읽어야 한다
    expect(parsed.rows[0].supplyAmount).toBe(100_000n);
    expect(parsed.rows[0].slipNo).toBe("2026/12/21-1");
    expect(parsed.rows[0].shipDate).toBe("2026-12-21");
  });

  it("2. 금액(공급가액·부가세·금액합계)이 빈칸일 때 0원 오탐 없이 수량 일치로 처리한다", () => {
    const grid = [
      ["일자-No.", "순번", "거래처", "품목코드", "수량", "공급가액", "부가세", "금액합계", "비고"],
      ["2026/12/21-2", "1", "4248801732", "MKRIA00601A0", 100, "", "", "", "SCM:PO-1:A-1:key001"],
    ];
    const parsed = parseEcountSalesGridWithMeta(grid);
    expect(parsed.rows[0].supplyAmount).toBeNull();
    expect(parsed.rows[0].vatAmount).toBeNull();
    expect(parsed.rows[0].totalAmount).toBeNull();

    const recon = reconcileShipmentVsEcountSales({
      shipmentLines: [baseShipment()],
      erpRows: parsed.rows,
      periodFrom: "2026-12-21",
      periodTo: "2026-12-21",
    });
    expect(recon.summary.matchedCount).toBe(1);
    expect(recon.summary.amountMismatchCount).toBe(0);
    expect(recon.lines[0].note).toContain("공란");
  });

  it.each([
    {
      name: "기간 밖 출하는 미반영으로 오탐하지 않는다 (P1-2)",
      shipDate: "2026-11-15",
      exportCount: 1,
      expectedCount: 0,
      expectedStatus: null,
    },
    {
      name: "기간 내 엑셀 미생성 출하는 NOT_EXPORTED로 분리한다 (P1-2)",
      shipDate: "2026-12-21",
      exportCount: 0,
      expectedCount: 1,
      expectedStatus: "NOT_EXPORTED",
    },
    {
      name: "기간 내 엑셀 생성 후 미반영은 UNREFLECTED로 표시한다 (P1-2)",
      shipDate: "2026-12-21",
      exportCount: 1,
      expectedCount: 1,
      expectedStatus: "UNREFLECTED",
    },
  ])("3. $name", ({ shipDate, exportCount, expectedCount, expectedStatus }) => {
    const recon = reconcileShipmentVsEcountSales({
      shipmentLines: [baseShipment({ shipDate, exportCount })],
      erpRows: [],
      periodFrom: "2026-12-01",
      periodTo: "2026-12-31",
    });
    expect(recon.lines.length).toBe(expectedCount);
    if (expectedStatus) {
      expect(recon.lines[0].status).toBe(expectedStatus);
    }
  });

  it("4. 500행이 넘는 출하(650행)도 절단 없이 전량 집계한다", () => {
    const rows = Array.from({ length: 650 }, (_, idx) => ({
      manufacturerCode: "DIA",
      itemCode: "MKRIA00601A0",
      lotNo: idx < 500 ? "A-1" : "A-10",
      shippedQty: 10,
    }));
    const byLot = aggregateShipmentsByLot(rows);
    expect(byLot.find((l) => l.lotNo === "A-1")?.totalShippedQty).toBe(5000);
    expect(byLot.find((l) => l.lotNo === "A-10")?.totalShippedQty).toBe(1500);
    expect(byLot.reduce((s, l) => s + l.totalShippedQty, 0)).toBe(6500);
  });

  it("5. 비슷한 LOT 문자열(A-1, A-10, A-11)은 정규화 정확 일치로만 구분된다", () => {
    const lots = ["A-1", "A-10", "A-11", " a-1 "];
    const target = normalizeLotNo("A-1");
    const matched = lots.filter((x) => normalizeLotNo(x) === target);
    expect(matched).toEqual(["A-1", " a-1 "]);
    expect(matched).not.toContain("A-10");
    expect(matched).not.toContain("A-11");
  });

  it("6. 음수 수량 행(반품/취소 전표)을 차감 반영 및 ERP 단독 음수 전표로 구분한다", () => {
    const grid = [
      ["일자-No.", "순번", "거래처", "품목코드", "수량", "공급가액", "부가세", "비고"],
      ["2026/12/21-1", "1", "4248801732", "MKRIA00601A0", 100, 100000, 10000, "SCM:PO-1:A-1:key001"],
      ["2026/12/21-2", "1", "4248801732", "MKRIA00601A0", -20, -20000, -2000, "SCM:PO-1:A-1:key001"],
      ["2026/12/21-3", "1", "4248801732", "MKRIA00601A0", -10, -10000, -1000, "원출하 미상 반품"],
    ];
    const parsed = parseEcountSalesGridWithMeta(grid);
    const recon = reconcileShipmentVsEcountSales({
      shipmentLines: [baseShipment()],
      erpRows: parsed.rows,
      periodFrom: "2026-12-21",
      periodTo: "2026-12-21",
    });
    const slLine = recon.lines.find((l) => l.shipmentLineId === "sl-1")!;
    expect(slLine.erpQty).toBe(80);
    expect(slLine.status).toBe("PARTIAL");

    const erpOnlyNeg = recon.lines.find((l) => l.status === "ERP_ONLY")!;
    expect(erpOnlyNeg.erpQty).toBe(-10);
    expect(erpOnlyNeg.note).toContain("음수 수량");
  });

  it("7. [P1-1] 추적 키는 일치하지만 품목 또는 거래처코드가 충돌하면 REVIEW_REQUIRED(확인 대기)로 분리한다", () => {
    const grid = [
      ["일자-No.", "순번", "거래처", "품목코드", "수량", "공급가액", "부가세", "비고"],
      ["2026/12/21-9", "1", "9999999999", "WRONG-ITEM", 100, 100000, 10000, "SCM:PO-1:A-1:key001"],
    ];
    const parsed = parseEcountSalesGridWithMeta(grid);
    const recon = reconcileShipmentVsEcountSales({
      shipmentLines: [baseShipment()],
      erpRows: parsed.rows,
      periodFrom: "2026-12-21",
      periodTo: "2026-12-21",
    });
    expect(recon.summary.reviewRequiredCount).toBe(1);
    expect(recon.summary.erpOnlyCount).toBe(0);
    expect(recon.summary.matchedCount).toBe(0);
    expect(recon.lines.find((l) => l.status === "REVIEW_REQUIRED")?.note).toContain("확인 대기");
  });

  it("8. [P2-6] 재다운로드로 최신 금액이 바뀌어도 ERP 추적 키의 최초 발급 이력 금액을 기준으로 대사한다", () => {
    const shipment = baseShipment({
      expectedByTraceKey: {
        "SCM:PO-1:A-1:key001": {
          supplyAmount: 100_000n,
          vatAmount: 10_000n,
          totalAmount: 110_000n,
        },
      },
      // Simulate a later re-download with changed price
      expectedSupply: 150_000n,
      expectedVat: 15_000n,
      expectedTotal: 165_000n,
    });
    const grid = [
      ["일자-No.", "순번", "거래처", "품목코드", "수량", "공급가액", "부가세", "금액합계", "비고"],
      ["2026/12/21-1", "1", "4248801732", "MKRIA00601A0", 100, 100000, 10000, 110000, "SCM:PO-1:A-1:key001"],
    ];
    const parsed = parseEcountSalesGridWithMeta(grid);
    const recon = reconcileShipmentVsEcountSales({
      shipmentLines: [shipment],
      erpRows: parsed.rows,
      periodFrom: "2026-12-21",
      periodTo: "2026-12-21",
    });
    expect(recon.summary.matchedCount).toBe(1);
    expect(recon.summary.amountMismatchCount).toBe(0);
  });

  it("실파일 검증: 실제 ECOUNT 판매현황내역(16열·MM/DD·판매처·합계·100행 반복헤더·동일일자 별도전표 2건·월계/총합계)을 오차 없이 파싱한다", () => {
    const grid = [
      ["회사명 : (주)웨트러스트 / 2026/11/01  ~ 2026/11/30"],
      ["일자", "구분", "판매처", "품목코드", "품목", "규격", "PCS", "Pack", "단가", "공급가액", "부가세", "합계", "신규여부", "관리항목", "기타", "쇼핑몰"],
      ["11/02", "도매", "(주)경안에프앤씨", "CKRIE06001A0", "Inner感", "60PCS", 960, 16, 34545, 552727, 55273, 608000, "", "", "문자", "세금계산서"],
      ["11/02", "도매", "(주)경안에프앤씨", "CKRIE06001A0", "Inner感", "60PCS", 960, 16, 34545, 552727, 55273, 608000, "", "", "문자", "세금계산서"],
      ["2026/12/23 (수) 오후 3:01:02"],
      ["회사명 : (주)웨트러스트 / 2026/11/01  ~ 2026/11/30"],
      ["일자", "구분", "판매처", "품목코드", "품목", "규격", "PCS", "Pack", "단가", "공급가액", "부가세", "합계", "신규여부", "관리항목", "기타", "쇼핑몰"],
      ["11/03", "도매", "주식회사 노블스", "MKRI001001A0", "INCLEAR", "10PCS", 7680, 768, 4850, 3724800, 372480, 4097280, "", "", "", ""],
      ["11 계", "", "", "", "", "", "", 800, "", 4830254, 483026, 5313280],
      ["총합계", "", "", "", "", "", 9600, 800, "", 4830254, 483026, 5313280],
    ];
    const parsed = parseEcountSalesGridWithMeta(grid);
    expect(parsed.rows.length).toBe(3);
    expect(parsed.rows[0].shipDate).toBe("2026-11-02");
    expect(parsed.rows[0].customerName).toBe("(주)경안에프앤씨");
    expect(parsed.rows[0].qty).toBe(16); // Pack (NOT PCS 960!)
    expect(parsed.rows[0].totalAmount).toBe(608_000n);
    expect(parsed.rows[2].shipDate).toBe("2026-11-03");
    expect(parsed.rows[2].customerName).toBe("주식회사 노블스");
    expect(parsed.rows[2].qty).toBe(768);
  });
});
