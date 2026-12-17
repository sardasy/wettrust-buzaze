import { describe, expect, it } from "vitest";
import { buildErpDraftDocument, renderErpDraftHtml } from "@/modules/closing";

describe("ERP 기안자료 자동 생성 (ECOUNT 공통서식)", () => {
  it("builds title, ref, paid-only transaction table, vendor highlights, tooling attachment flag, separate purchase vs pay totals, and never copies account numbers or prior approver comments", () => {
    const doc = buildErpDraftDocument({
      yearMonth: "2026-11",
      prevDraftRef: "2026/11/10 -5",
      defaultPaymentDate: "2026-12-24",
      lines: [
        {
          vendorName: "좋은상자",
          category: "부자재",
          itemName: "페미로사인티마젤 6P 목형비",
          spec: "ea",
          quantity: 1,
          unitPrice: 180000,
          defaultUnitPrice: 180000,
          supplyAmount: 180_000n,
          vatAmount: 18_000n,
          totalAmount: 198_000n,
          taxType: "TAXABLE",
          paymentType: "PAID",
          note: "신규 칼선",
        },
        {
          vendorName: "좋은상자",
          category: "부자재",
          itemName: "이너감 모이스처라이징젤 200P 패드-소",
          spec: "ea",
          quantity: 3000,
          unitPrice: 0,
          supplyAmount: 0n,
          vatAmount: 0n,
          totalAmount: 0n,
          taxType: "TAXABLE",
          paymentType: "FREE",
        },
        {
          vendorName: "오타종패키징퍼시픽",
          category: "부자재",
          itemName: "인클리어 3P 단상자",
          spec: "ea",
          quantity: 15000,
          unitPrice: 131,
          defaultUnitPrice: 111, // 단가 변경 감지!
          supplyAmount: 1_965_000n,
          vatAmount: 196_500n,
          totalAmount: 2_161_500n,
          taxType: "TAXABLE",
          paymentType: "PAID",
        },
      ],
      vendorResults: [
        {
          vendorName: "오타종패키징퍼시픽",
          bankName: "기업은행",
          taxType: "TAXABLE",
          supplyAmount: 1_965_000n,
          vatAmount: 196_500n,
          totalAmount: 2_161_500n,
        },
        {
          vendorName: "좋은상자",
          bankName: "국민은행",
          taxType: "TAXABLE",
          supplyAmount: 180_000n,
          vatAmount: 18_000n,
          totalAmount: 198_000n,
        },
      ],
      exceptions: [
        {
          vendorName: "오타종패키징퍼시픽",
          code: "LEGACY_BUYER_ADDRESS",
          severity: "INFO",
          message: "구 주소(정자일로 27) 기재 — 변경 요청 필요",
        },
      ],
      exclusions: [
        {
          vendorName: "좋은상자",
          itemName: "이너감 모이스처라이징젤 200P 패드-소",
          reasonCode: "FREE_ITEM_EXCLUDED",
          reasonText: "무상 동봉 패드 매입 제외",
        },
      ],
      paymentOverrides: [
        {
          vendorName: "오타종패키징퍼시픽",
          excluded: true, // 이번 지급에서 보류 -> 매입 합계와 지급 합계 분리 확인!
        },
      ],
    });

    expect(doc.title).toBe("기안품의서(2026년 11월 - 부자재 구매의 건)");
    expect(doc.prevDraftRef).toBe("2026/11/10 -5");

    // FREE item excluded from transaction table
    const goodSection = doc.transactionSections.find((s) => s.vendorName === "좋은상자")!;
    expect(goodSection.lines).toHaveLength(1);
    expect(doc.grandPurchaseTotal).toBe(2_359_500n);
    // Payment total excludes 오타종 -> only 좋은상자 198,000원
    expect(doc.grandPayTotal).toBe(198_000n);

    // Vendor notes detect tooling cost, new item, price change, exclusion, warning
    const goodNote = doc.vendorNotes.find((n) => n.vendorName === "좋은상자")!;
    expect(goodNote.toolingCosts.length).toBe(1);
    expect(goodNote.exclusions[0]).toContain("무상 동봉 패드");

    const otaNote = doc.vendorNotes.find((n) => n.vendorName === "오타종패키징퍼시픽")!;
    expect(otaNote.priceChanges[0]).toContain("111원 → 청구단가 131원");
    expect(otaNote.warnings[0]).toContain("구 주소");

    // Tooling attachment automatically marked required
    expect(doc.hasToolingCost).toBe(true);
    const toolingAttachment = doc.attachments.find((a) => a.name.includes("동판·목형"))!;
    expect(toolingAttachment.required).toBe(true);

    // HTML output never contains raw bank account numbers or prior approver names
    const html = renderErpDraftHtml(doc);
    expect(html).toContain("관리부 확인 (자동복사 제외)");
    expect(html).toContain("2026/11/10 -5");
    expect(html).not.toContain("608601-01-307374");
    expect(html).not.toContain("조인희");
    expect(html).not.toContain("김기덕");
  });
});
