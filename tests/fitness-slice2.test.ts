import { describe, expect, it } from "vitest";
import {
  buildBaseConfirmationNo,
  buildRevisionConfirmationNo,
  calculateLineAmounts,
  computeLineReceiptProgress,
} from "@/modules/procurement/math";
import { NOV_2026_LINES } from "../scripts/generate-nov2026-fixtures";

describe("Slice 2 Part 2A Fitness Tests (①②③④⑧)", () => {
  it("④ 롤·KG 소수 수량 및 소수 단가 반올림 오차 0원", () => {
    // 청주씨엠씨 R/L decimal quantities
    const r1 = calculateLineAmounts({ netQty: 7.7, unitPrice: 43000, taxType: "TAXABLE" });
    expect(r1.supplyAmount).toBe(331_100n);
    expect(r1.vatAmount).toBe(33_110n);
    expect(r1.totalAmount).toBe(364_210n);

    const r2 = calculateLineAmounts({ netQty: 6.6, unitPrice: 43000, taxType: "TAXABLE" });
    expect(r2.supplyAmount).toBe(283_800n);
    expect(r2.vatAmount).toBe(28_380n);
    expect(r2.totalAmount).toBe(312_180n);

    // Split decimal receipts: 3.3 + 4.4 = 7.7 R/L -> 0 KRW drift
    const splitA = calculateLineAmounts({ netQty: 3.3, unitPrice: 43000, taxType: "TAXABLE" });
    const splitB = calculateLineAmounts({ netQty: 4.4, unitPrice: 43000, taxType: "TAXABLE" });
    expect(splitA.supplyAmount + splitB.supplyAmount).toBe(r1.supplyAmount);
    expect(splitA.vatAmount + splitB.vatAmount).toBe(r1.vatAmount);
    expect(splitA.totalAmount + splitB.totalAmount).toBe(r1.totalAmount);

    // 마이픽셀아트 decimal unit price (34.5원)
    const mp1 = calculateLineAmounts({ netQty: 11500, unitPrice: 34.5, taxType: "TAXABLE" });
    expect(mp1.supplyAmount).toBe(396_750n);
    expect(mp1.vatAmount).toBe(39_675n);
    expect(mp1.totalAmount).toBe(436_425n);

    const mp2 = calculateLineAmounts({ netQty: 2500, unitPrice: 34.5, taxType: "TAXABLE" });
    expect(mp2.supplyAmount).toBe(86_250n);
    expect(mp2.vatAmount).toBe(8_625n);
    expect(mp2.totalAmount).toBe(94_875n);

    // 메디트리 KG
    const mt = calculateLineAmounts({ netQty: 54, unitPrice: 136620, taxType: "TAXABLE" });
    expect(mt.supplyAmount).toBe(7_377_480n);
    expect(mt.vatAmount).toBe(737_748n);
    expect(mt.totalAmount).toBe(8_115_228n);

    // 비타네이쳐 영세율
    const vn = calculateLineAmounts({ netQty: 3072, unitPrice: 2048, taxType: "ZERO_RATED" });
    expect(vn.supplyAmount).toBe(6_291_456n);
    expect(vn.vatAmount).toBe(0n);
    expect(vn.totalAmount).toBe(6_291_456n);
  });

  it("② 분할 입고 누적·잔량 계산 및 ③ 반품 차감 계산", () => {
    // Split receipts: order 1,920 -> 1,280 + 640 = 1,920 (remaining 0)
    const split = computeLineReceiptProgress({
      orderQty: 1920,
      receipts: [
        { type: "RECEIPT", quantity: 1280, status: "CONFIRMED" },
        { type: "RECEIPT", quantity: 640, status: "CONFIRMED" },
      ],
    });
    expect(split.receivedGrossQty).toBe(1920);
    expect(split.returnedQty).toBe(0);
    expect(split.receivedNetQty).toBe(1920);
    expect(split.remainingQty).toBe(0);

    // Return deduction: order 100 -> receive 80 -> return 15 -> net 65, remaining 35
    const withReturn = computeLineReceiptProgress({
      orderQty: 100,
      receipts: [
        { type: "RECEIPT", quantity: 80, status: "CONFIRMED" },
        { type: "RETURN", quantity: 15, status: "CONFIRMED" },
      ],
    });
    expect(withReturn.receivedGrossQty).toBe(80);
    expect(withReturn.returnedQty).toBe(15);
    expect(withReturn.receivedNetQty).toBe(65);
    expect(withReturn.remainingQty).toBe(35);
  });

  it("① 전체 11월 53개 발주·입고행 집계 시 10개 업체 및 총액 138,955,482원 일치", () => {
    const byVendor = new Map<string, bigint>();
    let grandTotal = 0n;

    for (const line of NOV_2026_LINES) {
      const { totalAmount } = calculateLineAmounts({
        netQty: line.quantity,
        unitPrice: line.unitPrice,
        taxType: line.zeroRated ? "ZERO_RATED" : "TAXABLE",
      });
      const v = line.vendor.replace(/\n/g, "");
      byVendor.set(v, (byVendor.get(v) ?? 0n) + totalAmount);
      grandTotal += totalAmount;
    }

    expect(byVendor.size).toBe(10);
    expect(grandTotal).toBe(138_955_482n);
  });

  it("⑧ 마감확인서 번호 규칙 및 수정본(-R1, -R2) 생성", () => {
    const base = buildBaseConfirmationNo("2026-11", "V011");
    expect(base).toBe("WT-202611-V011");
    expect(buildRevisionConfirmationNo(base, 0)).toBe("WT-202611-V011");
    expect(buildRevisionConfirmationNo(base, 1)).toBe("WT-202611-V011-R1");
    expect(buildRevisionConfirmationNo(base, 2)).toBe("WT-202611-V011-R2");
  });
});
