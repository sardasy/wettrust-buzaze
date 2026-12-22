import { describe, expect, it } from "vitest";
import type { Vendor } from "@prisma/client";
import { reconcileThreeWay } from "@/modules/closing";
import {
  createItemMatcher,
  formatBizNo,
  normalizeBizNoDigits,
  type ItemWithVendorName,
} from "@/modules/master";
import {
  SEED_COMPANY_PROFILE,
  SEED_ITEMS,
  SEED_VENDORS,
} from "../prisma/seed-data";
import {
  NOV_2026_HOMETAX_INVOICES,
  NOV_2026_LINES,
} from "../scripts/generate-nov2026-fixtures";

function buildMockVendors(): Vendor[] {
  const now = new Date();
  return SEED_VENDORS.map((v, idx) => {
    const digits = normalizeBizNoDigits(v.businessRegNo);
    return {
      id: `vendor-${idx + 1}`,
      code: v.code,
      ecountVendorCode: v.code,
      name: v.name,
      legalName: v.legalName,
      businessRegNo: formatBizNo(digits),
      businessRegNoDigits: digits,
      aliases: v.aliases,
      taxType: v.taxType,
      billingBasis: v.billingBasis ?? "DELIVERY",
      bankName: v.bankName ?? null,
      accountNo: v.accountNo ?? null,
      accountHolder: v.accountHolder ?? null,
      contactPhone: null,
      contactEmail: null,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
  });
}

function buildBaselineInputs() {
  const internalLines = NOV_2026_LINES.map((l) => {
    const supply = BigInt(Math.round(l.quantity * l.unitPrice));
    const vat = l.zeroRated ? 0n : BigInt(Math.round(Number(supply) * 0.1));
    return {
      vendorId: null,
      vendorNameRaw: l.vendor.replace(/\n/g, ""),
      businessRegNoRaw: l.bizNo,
      supplyAmount: supply,
      vatAmount: vat,
      totalAmount: supply + vat,
      taxType: (l.zeroRated ? "ZERO_RATED" : "TAXABLE") as "ZERO_RATED" | "TAXABLE",
    };
  });

  const ecountLines = internalLines.map((l) => ({ ...l }));

  const hometaxInvoices = NOV_2026_HOMETAX_INVOICES.map((inv) => ({
    vendorId: null,
    vendorNameRaw: inv.supplierName,
    businessRegNoRaw: inv.supplierBizNo,
    supplyAmount: BigInt(inv.supplyAmount),
    vatAmount: BigInt(inv.vatAmount),
    totalAmount: BigInt(inv.totalAmount),
    taxType: (inv.vatAmount === 0 ? "ZERO_RATED" : "TAXABLE") as
      | "ZERO_RATED"
      | "TAXABLE",
    approvalNo: inv.approvalNo,
    issueDate: inv.issueDate,
    buyerAddress: inv.buyerAddress,
  }));

  return { internalLines, ecountLines, hometaxInvoices };
}

describe("Slice 1 Failure (Negative) Tests", () => {
  it("1) 금액 1원 변경 -> AMOUNT_MISMATCH (ERROR 차단)", () => {
    const vendors = buildMockVendors();
    const { internalLines, ecountLines, hometaxInvoices } = buildBaselineInputs();

    // Mutate 좋은상자 Hometax supply & total by +1 KRW
    const target = hometaxInvoices.find((h) => h.vendorNameRaw.includes("좋은상자"))!;
    target.supplyAmount += 1n;
    target.totalAmount += 1n;

    const summary = reconcileThreeWay({
      vendors,
      internalLines,
      ecountLines,
      hometaxInvoices,
      targetYearMonth: "2026-11",
      companyProfile: SEED_COMPANY_PROFILE,
    });

    const goodbox = summary.vendors.find((v) => v.vendorName === "좋은상자")!;
    expect(goodbox.status).toBe("EXCEPTION");
    expect(goodbox.diffEcountVsHometax).toBe(-1n);
    expect(
      goodbox.exceptions.some(
        (e) => e.code === "AMOUNT_MISMATCH" && e.severity === "ERROR"
      )
    ).toBe(true);
  });

  it("2) 세금계산서 1건 삭제 -> MISSING_IN_HOMETAX (ERROR 차단)", () => {
    const vendors = buildMockVendors();
    const { internalLines, ecountLines, hometaxInvoices } = buildBaselineInputs();

    // Delete 청주씨엠씨 Hometax invoice
    const filteredHometax = hometaxInvoices.filter(
      (h) => !h.vendorNameRaw.includes("청주씨엠씨")
    );

    const summary = reconcileThreeWay({
      vendors,
      internalLines,
      ecountLines,
      hometaxInvoices: filteredHometax,
      targetYearMonth: "2026-11",
      companyProfile: SEED_COMPANY_PROFILE,
    });

    const cj = summary.vendors.find((v) => v.vendorName === "청주씨엠씨")!;
    expect(cj.status).toBe("EXCEPTION");
    expect(
      cj.exceptions.some(
        (e) => e.code === "MISSING_IN_HOMETAX" && e.severity === "ERROR"
      )
    ).toBe(true);
  });

  it("3) 승인번호 중복 -> DUPLICATE_APPROVAL_NO (ERROR 차단)", () => {
    const vendors = buildMockVendors();
    const { internalLines, ecountLines, hometaxInvoices } = buildBaselineInputs();

    // Duplicate 메디트리 invoice approval number
    const med = hometaxInvoices.find((h) => h.vendorNameRaw.includes("메디트리"))!;
    hometaxInvoices.push({
      ...med,
      supplyAmount: 0n,
      vatAmount: 0n,
      totalAmount: 0n,
    });

    const summary = reconcileThreeWay({
      vendors,
      internalLines,
      ecountLines,
      hometaxInvoices,
      targetYearMonth: "2026-11",
      companyProfile: SEED_COMPANY_PROFILE,
    });

    const medResult = summary.vendors.find((v) => v.vendorName === "메디트리")!;
    expect(medResult.status).toBe("EXCEPTION");
    expect(
      medResult.exceptions.some(
        (e) => e.code === "DUPLICATE_APPROVAL_NO" && e.severity === "ERROR"
      )
    ).toBe(true);
  });

  it("4) 12월 작성일자 혼입 -> PERIOD_MISMATCH (귀속월 ERROR 차단)", () => {
    const vendors = buildMockVendors();
    const { internalLines, ecountLines, hometaxInvoices } = buildBaselineInputs();

    // Change 두원메디텍 issueDate to 2026-12-01 inside 2026-11 closing period
    const dw = hometaxInvoices.find((h) => h.vendorNameRaw.includes("두원메디텍"))!;
    dw.issueDate = "2026-12-01";

    const summary = reconcileThreeWay({
      vendors,
      internalLines,
      ecountLines,
      hometaxInvoices,
      targetYearMonth: "2026-11",
      companyProfile: SEED_COMPANY_PROFILE,
    });

    const dwResult = summary.vendors.find((v) => v.vendorName === "두원메디텍")!;
    expect(dwResult.status).toBe("EXCEPTION");
    expect(
      dwResult.exceptions.some(
        (e) => e.code === "PERIOD_MISMATCH" && e.severity === "ERROR"
      )
    ).toBe(true);
  });

  it("5) 미등록 원품명 -> unmapped >= 1", () => {
    const now = new Date();
    const mockItems: ItemWithVendorName[] = SEED_ITEMS.map((it, idx) => ({
      id: `item-${idx + 1}`,
      ecountCode: null,
      ecountItemCode: it.vendorItemCode,
      vendorItemCode: it.vendorItemCode,
      kind: "MATERIAL" as const,
      name: it.name,
      rawNameAliases: it.rawNameAliases,
      category: it.category,
      spec: it.spec ?? null,
      size: null,
      unit: it.unit,
      stockUnit: null,
      defaultUnitPrice: null,
      paymentType: it.paymentType,
      inventoryTracked: true,
      note: it.note ?? null,
      vendorId: null,
      importId: null,
      vendorName: it.vendorName,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    }));

    const itemMatcher = createItemMatcher(mockItems);
    const inputs = [
      ...NOV_2026_LINES.map((l) => ({
        vendor: l.vendor,
        raw: l.rawItemName ?? l.itemName,
      })),
      { vendor: "좋은상자", raw: "신규미등록단상자-99999999XX" },
    ];

    const unmapped = inputs.filter(
      (x) => !itemMatcher.match({ vendorName: x.vendor, rawItemName: x.raw })
    );
    expect(unmapped.length).toBeGreaterThanOrEqual(1);
    expect(unmapped[0].raw).toBe("신규미등록단상자-99999999XX");
  });
});
