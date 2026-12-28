import { describe, expect, it } from "vitest";
import { hasExplicitFreeEvidence, reconcileThreeWay } from "../src/modules/closing";
import type { Vendor } from "@prisma/client";

function makeVendor(over: Partial<Vendor> = {}): Vendor {
  return {
    id: "v-1",
    code: null,
    ecountVendorCode: "1234567890",
    name: "테스트부자재",
    legalName: null,
    businessRegNo: "123-45-67890",
    businessRegNoDigits: "1234567890",
    taxType: "TAXABLE",
    billingBasis: "DELIVERY",
    bankName: null,
    accountNo: null,
    accountHolder: null,
    contactEmail: null,
    contactPhone: null,
    aliases: [],
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

describe("05~06단계 단위 검증 (T13 · T15 일부 모의 · T16 1차)", () => {
  it("T13: 유·무상 열(명시 FREE)과 비고 무상 근거는 인정하고, 단가 0원으로 자동 FREE 된 행은 미확인으로 검출한다", () => {
    expect(hasExplicitFreeEvidence("무상 샘플 제공")).toBe(true);
    expect(hasExplicitFreeEvidence("")).toBe(false);
    expect(hasExplicitFreeEvidence("일반 납품")).toBe(false);

    const vendor = makeVendor();

    // 1) 유·무상 열에 명시적으로 FREE 기재(비고 공란이어도 유효한 무상 근거)
    const explicitFreeCol = reconcileThreeWay({
      vendors: [vendor],
      internalLines: [
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: 19_330_000n,
          vatAmount: 1_933_000n,
          totalAmount: 21_263_000n,
          quantity: 193_300,
          unitPrice: 100,
          paymentType: "PAID",
          paymentTypeExplicit: true,
          note: "",
          itemName: "봉합스티커(유상)",
        },
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: 0n,
          vatAmount: 0n,
          totalAmount: 0n,
          quantity: 13_000,
          unitPrice: 0,
          paymentType: "FREE",
          paymentTypeExplicit: true,
          note: "",
          itemName: "봉합스티커(유무상열 명시 무상)",
        },
      ],
      ecountLines: [],
      hometaxInvoices: [
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: 19_330_000n,
          vatAmount: 1_933_000n,
          totalAmount: 21_263_000n,
          approvalNo: "20261115-10000001-00000001",
          issueDate: "2026-11-15",
        },
      ],
      targetYearMonth: "2026-11",
    });
    expect(explicitFreeCol.unverifiedFreePriceCount).toBe(0);
    expect(explicitFreeCol.internalSupplyTotal).toBe(19_330_000n);
    expect(explicitFreeCol.matchedCount).toBe(1);
    // T16 1차: 발주·입고(R10) 미검증 표기 확인
    expect(explicitFreeCol.r10ReceiptVerificationStatus).toBe("NOT_VERIFIED_PHASE1");
    expect(explicitFreeCol.r10Notice).toContain("미검증");

    // 2) 단가 0원이라 자동으로 paymentType="FREE"가 된 행(paymentTypeExplicit: false) + 비고 없음 → 근거 불인정, 미확인 검출!
    const autoFreeWithoutEvidence = reconcileThreeWay({
      vendors: [vendor],
      internalLines: [
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: 19_330_000n,
          vatAmount: 1_933_000n,
          totalAmount: 21_263_000n,
          quantity: 193_300,
          unitPrice: 100,
          paymentType: "PAID",
          paymentTypeExplicit: true,
          note: "",
          itemName: "봉합스티커(유상)",
        },
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: 0n,
          vatAmount: 0n,
          totalAmount: 0n,
          quantity: 13_000,
          unitPrice: 0,
          paymentType: "FREE",
          paymentTypeExplicit: false,
          note: "",
          itemName: "봉합스티커(자동FREE·근거없음)",
        },
      ],
      ecountLines: [],
      hometaxInvoices: [
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: 19_330_000n,
          vatAmount: 1_933_000n,
          totalAmount: 21_263_000n,
          approvalNo: "20261115-10000001-00000001",
          issueDate: "2026-11-15",
        },
      ],
      targetYearMonth: "2026-11",
    });
    expect(autoFreeWithoutEvidence.unverifiedFreePriceCount).toBe(1);
    expect(autoFreeWithoutEvidence.internalSupplyTotal).toBe(19_330_000n);
    expect(
      autoFreeWithoutEvidence.exceptions.some((e) => e.message.includes("단가 미확인·무상 근거 누락"))
    ).toBe(true);
  });

  it("T15 (일부 모의): 중복 승인번호·타월 혼입 차단 및 수정계산서(음수+정정) 순액 반영을 검증한다", () => {
    const vendor = makeVendor();

    // 1) 수정계산서 순액 반영: 원분 1,000,000 + 취소(-1,000,000) + 정정(900,000) = 순액 900,000
    const amended = reconcileThreeWay({
      vendors: [vendor],
      internalLines: [
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: 900_000n,
          vatAmount: 90_000n,
          totalAmount: 990_000n,
        },
      ],
      ecountLines: [],
      hometaxInvoices: [
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: 1_000_000n,
          vatAmount: 100_000n,
          totalAmount: 1_100_000n,
          approvalNo: "20261010-10000001-00000001",
          issueDate: "2026-10-10",
        },
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: -1_000_000n,
          vatAmount: -100_000n,
          totalAmount: -1_100_000n,
          approvalNo: "20261012-10000001-00000002",
          issueDate: "2026-10-12",
        },
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: 900_000n,
          vatAmount: 90_000n,
          totalAmount: 990_000n,
          approvalNo: "20261012-10000001-00000003",
          issueDate: "2026-10-12",
        },
      ],
      targetYearMonth: "2026-10",
    });
    expect(amended.hometaxGrandTotal).toBe(990_000n);
    expect(amended.matchedCount).toBe(1);
    expect(amended.exceptions).toHaveLength(0);

    // 2) 전월 혼입 + 중복 승인번호 동시 검출
    const invalid = reconcileThreeWay({
      vendors: [vendor],
      internalLines: [
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: 200_000n,
          vatAmount: 20_000n,
          totalAmount: 220_000n,
        },
      ],
      ecountLines: [],
      hometaxInvoices: [
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: 100_000n,
          vatAmount: 10_000n,
          totalAmount: 110_000n,
          approvalNo: "20260930-DUP00001-00000001",
          issueDate: "2026-09-30",
        },
        {
          vendorId: vendor.id,
          vendorNameRaw: vendor.name,
          businessRegNoRaw: vendor.businessRegNo,
          supplyAmount: 100_000n,
          vatAmount: 10_000n,
          totalAmount: 110_000n,
          approvalNo: "20260930-DUP00001-00000001",
          issueDate: "2026-10-05",
        },
      ],
      targetYearMonth: "2026-10",
    });
    expect(invalid.exceptions.some((e) => e.code === "DUPLICATE_APPROVAL_NO" && e.severity === "ERROR")).toBe(true);
    expect(invalid.exceptions.some((e) => e.code === "PERIOD_MISMATCH" && e.severity === "ERROR")).toBe(true);
  });
});
