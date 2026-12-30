import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import type { Vendor } from "@prisma/client";
import {
  buildDraftClosingWorkbook,
  buildErpDraftDocument,
  reconcileThreeWay,
} from "@/modules/closing";
import { formatBizNo, normalizeBizNoDigits } from "@/modules/master";
import { SEED_COMPANY_PROFILE, SEED_VENDORS } from "../prisma/seed-data";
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
      taxType: (l.zeroRated ? "ZERO_RATED" : "TAXABLE") as
        | "ZERO_RATED"
        | "TAXABLE",
    };
  });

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

  return { internalLines, hometaxInvoices };
}

describe("Closing Automatic 2-Way / 3-Way Reconciliation Mode", () => {
  it("ECOUNT 구매현황 미업로드(0행) 시 자동으로 TWO_WAY 모드로 대사하고 내부=홈택스 일치 업체를 MATCHED 처리한다", async () => {
    const vendors = buildMockVendors();
    const { internalLines, hometaxInvoices } = buildBaselineInputs();

    const summary = reconcileThreeWay({
      vendors,
      internalLines,
      ecountLines: [],
      hometaxInvoices,
      targetYearMonth: "2026-11",
      companyProfile: SEED_COMPANY_PROFILE,
    });

    expect(summary.mode).toBe("TWO_WAY");
    expect(summary.vendorCount).toBe(10);
    expect(summary.matchedCount).toBe(10);
    expect(summary.exceptionVendorCount).toBe(0);
    expect(
      summary.exceptions.some((e) => e.code === "MISSING_IN_ECOUNT")
    ).toBe(false);
    expect(
      summary.exceptions.filter((e) => e.severity === "ERROR")
    ).toHaveLength(0);

    // Draft Excel Sheet 2 should reflect 2-way summary & Internal-Hometax diff = 0
    const buf = await buildDraftClosingWorkbook({
      yearMonth: "2026-11",
      lines: [],
      reconciliation: summary,
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const sheet2 = wb.getWorksheet("2자 대사 요약");
    expect(sheet2).toBeDefined();
    expect(String(sheet2!.getCell("A1").value)).toContain("2자 대사 요약");
    expect(sheet2!.getRow(4).getCell(7).value).toBe("내부-홈택스");

    // ERP draft document should state 2-way match in bullets
    const erpDraft = buildErpDraftDocument({
      yearMonth: "2026-11",
      reconciliationMode: "TWO_WAY",
      lines: [],
      vendorResults: summary.vendors.map((v) => ({
        vendorId: v.vendorId,
        vendorName: v.vendorName,
        businessRegNo: v.businessRegNo,
        bankName: null,
        taxType: v.taxType,
        supplyAmount: v.hometaxSupply,
        vatAmount: v.hometaxVat,
        totalAmount: v.hometaxTotal,
      })),
      exceptions: [],
      exclusions: [],
    });
    expect(
      erpDraft.vendorNotes[0].summaryBullets.some((b) =>
        b.includes("2자 대사 일치")
      )
    ).toBe(true);
  });

  it("TWO_WAY 모드에서도 내부명세 vs 홈택스 1원 차이와 홈택스/내부 누락은 ERROR로 차단한다", () => {
    const vendors = buildMockVendors();
    const { internalLines, hometaxInvoices } = buildBaselineInputs();

    // 1) Mutate 좋은상자 Hometax +1 KRW
    const target = hometaxInvoices.find((h) =>
      h.vendorNameRaw.includes("좋은상자")
    )!;
    target.supplyAmount += 1n;
    target.totalAmount += 1n;

    // 2) Drop 청주씨엠씨 from Hometax
    const filteredHometax = hometaxInvoices.filter(
      (h) => !h.vendorNameRaw.includes("청주씨엠씨")
    );

    const summary = reconcileThreeWay({
      vendors,
      internalLines,
      ecountLines: [],
      hometaxInvoices: filteredHometax,
      targetYearMonth: "2026-11",
      companyProfile: SEED_COMPANY_PROFILE,
    });

    expect(summary.mode).toBe("TWO_WAY");

    const goodbox = summary.vendors.find((v) => v.vendorName === "좋은상자")!;
    expect(goodbox.status).toBe("EXCEPTION");
    expect(goodbox.diffInternalVsHometax).toBe(-1n);
    expect(
      goodbox.exceptions.some(
        (e) => e.code === "AMOUNT_MISMATCH" && e.severity === "ERROR"
      )
    ).toBe(true);

    const cj = summary.vendors.find((v) => v.vendorName === "청주씨엠씨")!;
    expect(cj.status).toBe("EXCEPTION");
    expect(
      cj.exceptions.some(
        (e) => e.code === "MISSING_IN_HOMETAX" && e.severity === "ERROR"
      )
    ).toBe(true);
  });

  it("명시적 THREE_WAY 회차(mode: THREE_WAY)에서만 ECOUNT 구매현황 누락 업체를 ERROR로 차단하며, TWO_WAY 회차는 ECOUNT 행과 무관하게 2자 결과를 유지한다", () => {
    const vendors = buildMockVendors();
    const { internalLines, hometaxInvoices } = buildBaselineInputs();

    // ECOUNT uploaded, but missing 좋은상자
    const partialEcountLines = internalLines.filter(
      (l) => !l.vendorNameRaw.includes("좋은상자")
    );

    const twoWayFixed = reconcileThreeWay({
      vendors,
      internalLines,
      ecountLines: partialEcountLines,
      hometaxInvoices,
      mode: "TWO_WAY",
      targetYearMonth: "2026-11",
      companyProfile: SEED_COMPANY_PROFILE,
    });
    expect(twoWayFixed.mode).toBe("TWO_WAY");
    expect(twoWayFixed.matchedCount).toBe(10);
    expect(twoWayFixed.exceptionVendorCount).toBe(0);

    const summary = reconcileThreeWay({
      vendors,
      internalLines,
      ecountLines: partialEcountLines,
      hometaxInvoices,
      mode: "THREE_WAY",
      targetYearMonth: "2026-11",
      companyProfile: SEED_COMPANY_PROFILE,
    });

    expect(summary.mode).toBe("THREE_WAY");
    const goodbox = summary.vendors.find((v) => v.vendorName === "좋은상자")!;
    expect(goodbox.status).toBe("EXCEPTION");
    expect(
      goodbox.exceptions.some(
        (e) => e.code === "MISSING_IN_ECOUNT" && e.severity === "ERROR"
      )
    ).toBe(true);
  });
});
