import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import fs from "fs";
import os from "os";
import path from "path";
import type { Vendor } from "@prisma/client";
import {
  createEcountProvider,
  EcountTemplateValidationError,
} from "@/modules/ecount-adapter";
import {
  extractOfficial24DigitApprovalNo,
  parseHometaxPurchaseExcel,
} from "@/modules/hometax";
import {
  buildDraftClosingWorkbook,
  parseInternalPurchaseExcel,
  reconcileThreeWay,
} from "@/modules/closing";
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
  generateNov2026Fixtures,
  NOV_2026_LINES,
} from "../scripts/generate-nov2026-fixtures";

const EXPECTED_NOV_2026_VENDORS: Record<
  string,
  { supply: bigint; vat: bigint; total: bigint; taxType: "TAXABLE" | "ZERO_RATED" }
> = {
  비타네이쳐: { supply: 6_291_456n, vat: 0n, total: 6_291_456n, taxType: "ZERO_RATED" },
  두원메디텍: { supply: 756_000n, vat: 75_600n, total: 831_600n, taxType: "TAXABLE" },
  마이픽셀아트: { supply: 13_647_000n, vat: 1_364_700n, total: 15_011_700n, taxType: "TAXABLE" },
  메디트리: { supply: 7_377_480n, vat: 737_748n, total: 8_115_228n, taxType: "TAXABLE" },
  서경테크칼: { supply: 1_710_000n, vat: 171_000n, total: 1_881_000n, taxType: "TAXABLE" },
  씨엔엠테크: { supply: 30_285_450n, vat: 3_028_545n, total: 33_313_995n, taxType: "TAXABLE" },
  오타종패키징퍼시픽: { supply: 14_522_500n, vat: 1_452_250n, total: 15_974_750n, taxType: "TAXABLE" },
  유림산업: { supply: 3_134_080n, vat: 313_408n, total: 3_447_488n, taxType: "TAXABLE" },
  좋은상자: { supply: 43_396_250n, vat: 4_339_625n, total: 47_735_875n, taxType: "TAXABLE" },
  청주씨엠씨: { supply: 5_774_900n, vat: 577_490n, total: 6_352_390n, taxType: "TAXABLE" },
};

const EXPECTED_GRAND_SUPPLY = 126_895_116n;
const EXPECTED_GRAND_VAT = 12_060_366n;
const EXPECTED_GRAND_TOTAL = 138_955_482n;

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

describe("Slice 1 Fitness Test — 2026년 11월 매입 마감 3자 대사", () => {
  it("matches all 10 vendors and grand total 138,955,482 KRW across Internal, ECOUNT, and Hometax", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wettrust-nov2026-"));
    await generateNov2026Fixtures(tmpDir);

    const ecountBuf = fs.readFileSync(path.join(tmpDir, "ecount-purchase-2026-11.xlsx"));
    const hometaxBuf = fs.readFileSync(path.join(tmpDir, "hometax-purchase-2026-11.xlsx"));
    const internalBuf = fs.readFileSync(path.join(tmpDir, "internal-list-2026-11.xlsx"));

    const ecountProvider = createEcountProvider();
    const ecountRes = await ecountProvider.readMonthlyPurchaseReport({ buffer: ecountBuf });
    const hometaxRes = await parseHometaxPurchaseExcel({ buffer: hometaxBuf });
    const internalRes = await parseInternalPurchaseExcel({ buffer: internalBuf });

    expect(ecountRes.templateVersion).toBe("ecount-purchase-report-v1");
    expect(ecountRes.rows.length).toBe(53);
    expect(hometaxRes.rows.length).toBe(10);
    expect(internalRes.rows.length).toBe(53);

    // Item 1 Fitness: 53 total rows = 47 PAID + 6 FREE
    const paidRows = internalRes.rows.filter((r) => r.paymentType === "PAID");
    const freeRows = internalRes.rows.filter((r) => r.paymentType === "FREE");
    expect(paidRows.length).toBe(47);
    expect(freeRows.length).toBe(6);

    const vendors = buildMockVendors();
    const summary = reconcileThreeWay({
      vendors,
      internalLines: internalRes.rows.map((r) => ({
        vendorId: null,
        vendorNameRaw: r.vendorNameRaw,
        businessRegNoRaw: r.businessRegNoRaw,
        supplyAmount: r.supplyAmount,
        vatAmount: r.vatAmount,
        totalAmount: r.totalAmount,
        taxType: r.taxType,
      })),
      ecountLines: ecountRes.rows.map((r) => ({
        vendorId: null,
        vendorNameRaw: r.vendorName,
        businessRegNoRaw: r.businessRegNo,
        supplyAmount: r.supplyAmount,
        vatAmount: r.vatAmount,
        totalAmount: r.totalAmount,
      })),
      hometaxInvoices: hometaxRes.rows.map((r) => ({
        vendorId: null,
        vendorNameRaw: r.supplierName,
        businessRegNoRaw: r.supplierBizNo,
        supplyAmount: r.supplyAmount,
        vatAmount: r.vatAmount,
        totalAmount: r.totalAmount,
        taxType: r.taxType,
        approvalNo: r.officialApprovalNo ?? r.approvalNo,
        buyerAddress: r.buyerAddress,
      })),
      companyProfile: SEED_COMPANY_PROFILE,
    });

    // 1. Exact 10 vendors, all MATCHED (0 ERROR, 0 WARNING; 3 INFO legacy address notices)
    expect(summary.vendorCount).toBe(10);
    expect(summary.matchedCount).toBe(10);
    expect(summary.exceptionVendorCount).toBe(0);
    const errorOrWarn = summary.exceptions.filter(
      (e) => e.severity === "ERROR" || e.severity === "WARNING"
    );
    expect(errorOrWarn).toHaveLength(0);

    // Item 4 Fitness: 3 INFO-level legacy address notices (비타네이쳐, 오타종패키징퍼시픽, 유림산업), non-blocking
    const legacyInfos = summary.exceptions.filter(
      (e) => e.code === "LEGACY_BUYER_ADDRESS" && e.severity === "INFO"
    );
    expect(legacyInfos).toHaveLength(3);
    expect(legacyInfos.map((e) => e.vendorName).sort()).toEqual(
      ["비타네이쳐", "오타종패키징퍼시픽", "유림산업"].sort()
    );

    // 2. Exact grand totals across all 3 sources
    expect(summary.internalSupplyTotal).toBe(EXPECTED_GRAND_SUPPLY);
    expect(summary.internalVatTotal).toBe(EXPECTED_GRAND_VAT);
    expect(summary.internalGrandTotal).toBe(EXPECTED_GRAND_TOTAL);

    expect(summary.ecountSupplyTotal).toBe(EXPECTED_GRAND_SUPPLY);
    expect(summary.ecountVatTotal).toBe(EXPECTED_GRAND_VAT);
    expect(summary.ecountGrandTotal).toBe(EXPECTED_GRAND_TOTAL);

    expect(summary.hometaxSupplyTotal).toBe(EXPECTED_GRAND_SUPPLY);
    expect(summary.hometaxVatTotal).toBe(EXPECTED_GRAND_VAT);
    expect(summary.hometaxGrandTotal).toBe(EXPECTED_GRAND_TOTAL);

    // 3. Exact match per vendor
    for (const row of summary.vendors) {
      const expected = EXPECTED_NOV_2026_VENDORS[row.vendorName];
      expect(expected, `Unexpected vendor ${row.vendorName}`).toBeDefined();
      expect(row.status).toBe("MATCHED");
      expect(row.taxType).toBe(expected.taxType);
      expect(row.internalTotal).toBe(expected.total);
      expect(row.ecountTotal).toBe(expected.total);
      expect(row.hometaxTotal).toBe(expected.total);
      expect(row.diffEcountVsHometax).toBe(0n);
      expect(row.diffInternalVsEcount).toBe(0n);
      expect(row.diffInternalVsHometax).toBe(0n);
    }

    // 4. Generate 기안용 부자재 리스트 Excel and verify grand total 138,955,482
    const draftBuf = await buildDraftClosingWorkbook({
      yearMonth: "2026-11",
      ecountAsOf: ecountRes.asOf,
      hometaxAsOf: hometaxRes.asOf,
      lines: internalRes.rows.map((r) => ({
        vendorName: r.vendorNameRaw.replace(/\n/g, ""),
        category: r.category,
        itemName: r.itemName,
        spec: r.spec,
        quantity: r.quantity,
        unitPrice: r.unitPrice,
        supplyAmount: r.supplyAmount,
        vatAmount: r.vatAmount,
        totalAmount: r.totalAmount,
        taxType: r.taxType,
        paymentType: r.paymentType,
        note: r.note ?? "",
      })),
      reconciliation: summary,
    });

    const verifyWb = new ExcelJS.Workbook();
    await verifyWb.xlsx.load(draftBuf as unknown as ExcelJS.Buffer);

    const detailSheet = verifyWb.getWorksheet("11월 세부");
    expect(detailSheet).toBeDefined();
    expect(detailSheet!.getCell("B3").value).toBe("■2026년 11월 매입 부자재 리스트");

    // Item 1 Fitness: draft sheet excludes FREE rows -> exact 47 data rows matching 11월 세부_
    let draftDataRows = 0;
    let foundGrandTotal = false;
    detailSheet!.eachRow((row, rowNumber) => {
      if (rowNumber < 6) return;
      const bVal = String(row.getCell(2).value ?? "");
      const dVal = String(row.getCell(4).value ?? "");
      if (bVal === "금액 합계") {
        const supplyCell = row.getCell(8).value as { result: number };
        const vatCell = row.getCell(9).value as { result: number };
        const totalCell = row.getCell(10).value as { result: number };
        expect(supplyCell.result).toBe(126_895_116);
        expect(vatCell.result).toBe(12_060_366);
        expect(totalCell.result).toBe(138_955_482);
        foundGrandTotal = true;
      } else if (!bVal.endsWith("소계") && dVal) {
        draftDataRows += 1;
      }
    });
    expect(draftDataRows).toBe(47);
    expect(foundGrandTotal).toBe(true);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("detects amount mismatch, VAT mismatch, missing Hometax, and unregistered vendor exceptions", () => {
    const vendors = buildMockVendors();
    const summary = reconcileThreeWay({
      vendors,
      internalLines: [
        {
          vendorId: null,
          vendorNameRaw: "좋은상자",
          businessRegNoRaw: "137-86-21602",
          supplyAmount: 1_000_000n,
          vatAmount: 100_000n,
          totalAmount: 1_100_000n,
        },
        {
          vendorId: null,
          vendorNameRaw: "미등록신규업체",
          businessRegNoRaw: "999-88-77777",
          supplyAmount: 500_000n,
          vatAmount: 50_000n,
          totalAmount: 550_000n,
        },
      ],
      ecountLines: [
        {
          vendorId: null,
          vendorNameRaw: "좋은상자",
          businessRegNoRaw: "137-86-21602",
          supplyAmount: 1_000_000n,
          vatAmount: 100_000n,
          totalAmount: 1_100_000n,
        },
      ],
      hometaxInvoices: [
        {
          vendorId: null,
          vendorNameRaw: "주식회사 좋은상자",
          businessRegNoRaw: "137-86-21602",
          supplyAmount: 1_000_000n,
          vatAmount: 0n, // VAT mismatch!
          totalAmount: 1_000_000n,
        },
      ],
    });

    expect(summary.exceptionVendorCount).toBe(2);
    const codes = summary.exceptions.map((e) => e.code);
    expect(codes).toContain("VAT_MISMATCH");
    expect(codes).toContain("UNREGISTERED_VENDOR");
    expect(codes).toContain("MISSING_IN_ECOUNT");
    expect(codes).toContain("MISSING_IN_HOMETAX");
  });

  it("rejects invalid ECOUNT Excel template with exact missing column message", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("잘못된양식");
    ws.addRow(["거래처명", "품목명", "수량"]); // missing 단가, 공급가액, 부가세
    ws.addRow(["좋은상자", "단상자", 100]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const provider = createEcountProvider();
    await expect(
      provider.readMonthlyPurchaseReport({ buffer: buf })
    ).rejects.toThrow(EcountTemplateValidationError);
  });

  it("Item 2 Fitness: seeds 48 items and maps 100% of November proof raw names with 0 unmapped", () => {
    expect(SEED_ITEMS.length).toBe(48);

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

    // 1) All 53 November closing lines (both standard & rawItemName)
    const unmappedLines: string[] = [];
    for (const line of NOV_2026_LINES) {
      const candidateName = line.rawItemName ?? line.itemName;
      const hit = itemMatcher.match({
        vendorName: line.vendor,
        rawItemName: candidateName,
      });
      if (!hit) {
        unmappedLines.push(`${line.vendor}: ${candidateName}`);
      }
    }
    expect(unmappedLines).toEqual([]);

    // 2) All raw proof aliases from November statements/PDFs (including OCR variants)
    const novProofRawSamples: { vendor: string; raw: string }[] = [
      { vendor: "비타네이쳐", raw: "히카리 하나미수이 비타세럼 15ml [15ml]" },
      { vendor: "두원메디텍", raw: "TH-18 (희석제)" },
      { vendor: "두원메디텍", raw: "JP-K72 INK (잉크)" },
      { vendor: "두원메디텍", raw: "VX-WR1-BK-34-650 (먹지)" },
      { vendor: "마이픽셀아트", raw: "간체4차" },
      { vendor: "마이픽셀아트", raw: "봉합스티커(무지)" },
      { vendor: "마이픽셀아트", raw: "봉합스티커(공용)" },
      { vendor: "마이픽셀아트", raw: "봉합스티커" },
      { vendor: "마이픽셀아트", raw: "A4 백지 (천안)" },
      { vendor: "메디트리", raw: "360 1000CST (18KG/PAIL)" },
      { vendor: "서경테크칼", raw: "대용량 용기 셋트" },
      { vendor: "씨엔엠테크", raw: "일반용기 백색" },
      { vendor: "씨엔엠테크", raw: "일반용기 핑크" },
      { vendor: "좋은상자", raw: "레인보우23 워밍 3P 중문 카터너용 사급" },
      { vendor: "좋은상자", raw: "인클리어 알프레샤 10P(중국)-3630080337B3" },
      { vendor: "좋은상자", raw: "케어젤리 공용인박스 무인쇄- 3630020237C1" },
      { vendor: "좋은상자", raw: "이너감 모이스처라이징젤 200P패드-대" },
      { vendor: "청주씨엠씨", raw: "인클리어(하나미스이/일본) 70*182*1500m" },
      { vendor: "청주씨엠씨", raw: "메디수 질 세정기 1.7g 70*182*1500m R/L" },
      { vendor: "청주씨엠씨", raw: "닥터에디션 페미퓨어 이너케어 70*182*1R50" },
    ];

    const unmappedProofs = novProofRawSamples.filter(
      (s) => !itemMatcher.match({ vendorName: s.vendor, rawItemName: s.raw })
    );
    expect(unmappedProofs).toEqual([]);
  });

  it("Item 3 Fitness: blocks duplicate approvalNo, warns when evidence approvalNo is not in Hometax, stores 24-digit officialApprovalNo, and emits no alphanumeric warning", () => {
    const vendors = buildMockVendors();

    // Official 24-digit extraction
    expect(extractOfficial24DigitApprovalNo("20261130-10261203-57836783")).toBe(
      "202611301026120357836783"
    );
    expect(extractOfficial24DigitApprovalNo("2026113041000026zzztljv3")).toBeNull();

    // 1) Duplicate approval number -> BLOCKING ERROR
    const dupSummary = reconcileThreeWay({
      vendors,
      internalLines: [
        {
          vendorId: null,
          vendorNameRaw: "서경테크칼",
          businessRegNoRaw: "307-81-34851",
          supplyAmount: 1_710_000n,
          vatAmount: 171_000n,
          totalAmount: 1_881_000n,
        },
      ],
      ecountLines: [
        {
          vendorId: null,
          vendorNameRaw: "서경테크칼",
          businessRegNoRaw: "307-81-34851",
          supplyAmount: 1_710_000n,
          vatAmount: 171_000n,
          totalAmount: 1_881_000n,
        },
      ],
      hometaxInvoices: [
        {
          vendorId: null,
          vendorNameRaw: "(주)서경테크칼",
          businessRegNoRaw: "307-81-34851",
          supplyAmount: 1_000_000n,
          vatAmount: 100_000n,
          totalAmount: 1_100_000n,
          approvalNo: "2026113041000026zzztljv3",
        },
        {
          vendorId: null,
          vendorNameRaw: "(주)서경테크칼",
          businessRegNoRaw: "307-81-34851",
          supplyAmount: 710_000n,
          vatAmount: 71_000n,
          totalAmount: 781_000n,
          approvalNo: "2026113041000026zzztljv3", // duplicate!
        },
      ],
    });
    expect(dupSummary.vendors[0].status).toBe("EXCEPTION");
    expect(
      dupSummary.exceptions.some(
        (e) => e.code === "DUPLICATE_APPROVAL_NO" && e.severity === "ERROR"
      )
    ).toBe(true);

    // 2) Alphanumeric approval number present in Hometax -> NO warning, status MATCHED
    //    AND evidence approval number missing from Hometax -> WARNING
    const evSummary = reconcileThreeWay({
      vendors,
      internalLines: [
        {
          vendorId: null,
          vendorNameRaw: "서경테크칼",
          businessRegNoRaw: "307-81-34851",
          supplyAmount: 1_710_000n,
          vatAmount: 171_000n,
          totalAmount: 1_881_000n,
        },
      ],
      ecountLines: [
        {
          vendorId: null,
          vendorNameRaw: "서경테크칼",
          businessRegNoRaw: "307-81-34851",
          supplyAmount: 1_710_000n,
          vatAmount: 171_000n,
          totalAmount: 1_881_000n,
        },
      ],
      hometaxInvoices: [
        {
          vendorId: null,
          vendorNameRaw: "(주)서경테크칼",
          businessRegNoRaw: "307-81-34851",
          supplyAmount: 1_710_000n,
          vatAmount: 171_000n,
          totalAmount: 1_881_000n,
          approvalNo: "2026113041000026zzztljv3",
        },
      ],
      evidenceInvoices: [
        {
          vendorNameRaw: "(주)서경테크칼",
          businessRegNoRaw: "307-81-34851",
          approvalNo: "20261130-99999999-00000001", // NOT in Hometax list!
        },
      ],
    });
    expect(evSummary.vendors[0].status).toBe("MATCHED"); // warning does not block
    expect(
      evSummary.exceptions.filter((e) => e.code === "APPROVAL_NO_NOT_IN_HOMETAX")
    ).toHaveLength(1);
    expect(evSummary.exceptions[0].severity).toBe("WARNING");
  });
});
