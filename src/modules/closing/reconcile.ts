import type { CompanyProfile, Vendor } from "@prisma/client";
import { normalizeApprovalNo } from "@/modules/hometax";
import {
  createVendorMatcher,
  formatBizNo,
  normalizeBizNoDigits,
  normalizeVendorName,
} from "@/modules/master";
import type {
  BillingRequestReconcileInput,
  EvidenceApprovalInput,
  ReconcileExceptionDraft,
  ReconcileLineInput,
  ReconciliationMode,
  ReconciliationSummary,
  VendorReconciliationRow,
} from "./types";

interface MutableVendorBucket {
  vendor: Vendor | null;
  vendorKey: string;
  vendorName: string;
  businessRegNo: string | null;
  taxType: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
  internalCount: number;
  internalSupply: bigint;
  internalVat: bigint;
  internalTotal: bigint;
  ecountCount: number;
  ecountSupply: bigint;
  ecountVat: bigint;
  ecountTotal: bigint;
  hometaxCount: number;
  hometaxSupply: bigint;
  hometaxVat: bigint;
  hometaxTotal: bigint;
  hometaxApprovalNos: string[];
  hometaxMissingApprovalCount: number;
  hometaxRawInvoices: Array<{
    approvalNo: string;
    issueDate: string | null;
    supplyAmount: bigint;
    vatAmount: bigint;
  }>;
  hometaxIssueDates: string[];
  hometaxBuyerAddresses: string[];
  evidenceApprovalNos: string[];
  billingRequest?: BillingRequestReconcileInput;
  observedBizNos: Map<string, string>;
  unverifiedFreeItems: string[];
}

export function hasExplicitFreeEvidence(note: string | null | undefined): boolean {
  if (!note) return false;
  return /(무상|샘플|증정|서비스|free|무료|시제품|테스트용)/i.test(note);
}

function extractYearMonth(rawDate: string | null | undefined): string | null {
  if (!rawDate) return null;
  const cleaned = rawDate.trim().replace(/[./]/g, "-");
  const m = cleaned.match(/^(\d{4})-(\d{1,2})/);
  if (!m) return null;
  return `${m[1]}-${m[2].padStart(2, "0")}`;
}

function formatWon(n: bigint): string {
  return `${n.toLocaleString("ko-KR")}원`;
}

/**
 * Pure 3-way reconciliation engine across:
 * 1) Internal purchase detail (내부 명세/입고 기준)
 * 2) ECOUNT monthly purchase report (ecount-adapter)
 * 3) Hometax purchase tax invoices (홈택스 매입 전자세금계산서)
 */
export function reconcileThreeWay(params: {
  vendors: Vendor[];
  internalLines: ReconcileLineInput[];
  ecountLines: ReconcileLineInput[];
  hometaxInvoices: ReconcileLineInput[];
  evidenceInvoices?: EvidenceApprovalInput[];
  billingRequests?: BillingRequestReconcileInput[];
  targetYearMonth?: string | null;
  mode?: "AUTO" | ReconciliationMode;
  companyProfile?: Pick<
    CompanyProfile,
    "currentAddress" | "previousAddresses" | "legacyAddressKeywords"
  > | null;
}): ReconciliationSummary {
  const effectiveMode: ReconciliationMode =
    params.mode && params.mode !== "AUTO"
      ? params.mode
      : params.ecountLines.length === 0
      ? "TWO_WAY"
      : "THREE_WAY";
  const isTwoWay = effectiveMode === "TWO_WAY";
  // Q03 / GAP-04: TWO_WAY 고정 회차에서는 참고용/오입력 ECOUNT 구매행이 있어도 대사 계산에서 완전히 제외한다.
  const activeEcountLines = isTwoWay ? [] : params.ecountLines;

  const matcher = createVendorMatcher(params.vendors);
  const buckets = new Map<string, MutableVendorBucket>();

  // Cross-source vendor name -> 10-digit businessRegNo map
  const bizDigitsByNormName = new Map<string, string>();
  for (const src of [...params.hometaxInvoices, ...activeEcountLines]) {
    const digits = normalizeBizNoDigits(src.businessRegNoRaw);
    const normName = normalizeVendorName(src.vendorNameRaw);
    if (digits && normName && !bizDigitsByNormName.has(normName)) {
      bizDigitsByNormName.set(normName, digits);
    }
  }

  function getOrCreateBucket(line: ReconcileLineInput): MutableVendorBucket {
    const inferredDigits = bizDigitsByNormName.get(normalizeVendorName(line.vendorNameRaw)) ?? "";
    const effectiveBizRaw = line.businessRegNoRaw || inferredDigits || null;
    const matched = matcher.match({
      businessRegNo: effectiveBizRaw,
      vendorName: line.vendorNameRaw,
    });

    let vendorKey: string;
    let vendorName: string;
    let businessRegNo: string | null;

    if (matched) {
      vendorKey = matched.businessRegNoDigits;
      vendorName = matched.name;
      businessRegNo = matched.businessRegNo;
    } else {
      const digits = normalizeBizNoDigits(effectiveBizRaw);
      vendorKey = digits || `NAME:${normalizeVendorName(line.vendorNameRaw)}`;
      vendorName = line.vendorNameRaw.replace(/\r?\n/g, "").trim();
      businessRegNo = digits ? formatBizNo(digits) : null;
    }

    let bucket = buckets.get(vendorKey);
    if (!bucket) {
      bucket = {
        vendor: matched,
        vendorKey,
        vendorName,
        businessRegNo,
        taxType: matched?.taxType ?? line.taxType ?? "TAXABLE",
        internalCount: 0,
        internalSupply: 0n,
        internalVat: 0n,
        internalTotal: 0n,
        ecountCount: 0,
        ecountSupply: 0n,
        ecountVat: 0n,
        ecountTotal: 0n,
        hometaxCount: 0,
        hometaxSupply: 0n,
        hometaxVat: 0n,
        hometaxTotal: 0n,
        hometaxApprovalNos: [],
        hometaxMissingApprovalCount: 0,
        hometaxRawInvoices: [],
        hometaxIssueDates: [],
        hometaxBuyerAddresses: [],
        evidenceApprovalNos: [],
        observedBizNos: new Map(),
        unverifiedFreeItems: [],
      };
      buckets.set(vendorKey, bucket);
    }
    const explicitDigits = normalizeBizNoDigits(line.businessRegNoRaw);
    if (explicitDigits) {
      bucket.observedBizNos.set(explicitDigits, formatBizNo(explicitDigits));
    }
    return bucket;
  }

  for (const line of params.internalLines) {
    const b = getOrCreateBucket(line);
    b.internalCount += 1;
    b.internalSupply += line.supplyAmount;
    b.internalVat += line.vatAmount;
    b.internalTotal += line.totalAmount;
    const hasValidFreeEvidence =
      (line.paymentType === "FREE" && line.paymentTypeExplicit === true) ||
      hasExplicitFreeEvidence(line.note);
    if (
      typeof line.quantity === "number" &&
      line.quantity > 0 &&
      (line.unitPrice === 0 || line.unitPrice === null) &&
      line.supplyAmount === 0n &&
      !hasValidFreeEvidence
    ) {
      b.unverifiedFreeItems.push(line.itemName || `${b.vendorName} (${line.quantity})`);
    }
  }

  for (const line of activeEcountLines) {
    const b = getOrCreateBucket(line);
    b.ecountCount += 1;
    b.ecountSupply += line.supplyAmount;
    b.ecountVat += line.vatAmount;
    b.ecountTotal += line.totalAmount;
  }

  const hometaxApprovalCounts = new Map<string, number>();

  for (const inv of params.hometaxInvoices) {
    const b = getOrCreateBucket(inv);
    b.hometaxCount += 1;
    b.hometaxSupply += inv.supplyAmount;
    b.hometaxVat += inv.vatAmount;
    b.hometaxTotal += inv.totalAmount;
    if (inv.taxType === "ZERO_RATED") {
      b.taxType = "ZERO_RATED";
    }
    const normApproval = normalizeApprovalNo(inv.approvalNo);
    if (normApproval) {
      b.hometaxApprovalNos.push(normApproval);
      hometaxApprovalCounts.set(
        normApproval,
        (hometaxApprovalCounts.get(normApproval) ?? 0) + 1
      );
    } else if (inv.approvalNo !== undefined) {
      b.hometaxMissingApprovalCount += 1;
    }
    b.hometaxRawInvoices.push({
      approvalNo: normApproval,
      issueDate: inv.issueDate ?? null,
      supplyAmount: inv.supplyAmount,
      vatAmount: inv.vatAmount,
    });
    if (inv.issueDate) {
      b.hometaxIssueDates.push(inv.issueDate);
    }
    if (inv.buyerAddress) {
      b.hometaxBuyerAddresses.push(inv.buyerAddress);
    }
  }

  for (const br of params.billingRequests ?? []) {
    const b = getOrCreateBucket({
      vendorId: br.vendorId,
      vendorNameRaw: br.vendorNameRaw,
      businessRegNoRaw: br.businessRegNoRaw,
      supplyAmount: 0n,
      vatAmount: 0n,
      totalAmount: 0n,
    });
    b.billingRequest = br;
  }

  for (const ev of params.evidenceInvoices ?? []) {
    const b = getOrCreateBucket({
      vendorId: null,
      vendorNameRaw: ev.vendorNameRaw,
      businessRegNoRaw: ev.businessRegNoRaw ?? null,
      supplyAmount: 0n,
      vatAmount: 0n,
      totalAmount: 0n,
    });
    const normApproval = normalizeApprovalNo(ev.approvalNo);
    if (normApproval) {
      b.evidenceApprovalNos.push(normApproval);
    }
  }

  const vendorRows: VendorReconciliationRow[] = [];
  const allExceptions: ReconcileExceptionDraft[] = [];

  for (const b of buckets.values()) {
    const exceptions: ReconcileExceptionDraft[] = [];

    const diffEcountVsHometax = b.ecountTotal - b.hometaxTotal;
    const diffInternalVsEcount = b.internalTotal - b.ecountTotal;
    const diffInternalVsHometax = b.internalTotal - b.hometaxTotal;

    if (!b.vendor) {
      exceptions.push({
        vendorKey: b.vendorKey,
        vendorName: b.vendorName,
        businessRegNo: b.businessRegNo,
        code: "UNREGISTERED_VENDOR",
        severity: "WARNING",
        message: `마스터에 미등록된 협력사입니다 (${b.vendorName}${b.businessRegNo ? ` / ${b.businessRegNo}` : ""}).`,
        amountDiff: 0n,
      });
    } else if (b.observedBizNos.size > 0) {
      const mismatched = [...b.observedBizNos.entries()]
        .filter(([digits]) => digits !== b.vendor!.businessRegNoDigits)
        .map(([, formatted]) => formatted);
      if (mismatched.length > 0) {
        exceptions.push({
          vendorKey: b.vendorKey,
          vendorName: b.vendorName,
          businessRegNo: b.businessRegNo,
          code: "UNREGISTERED_VENDOR",
          severity: "ERROR",
          message: `사업자등록번호 불일치 차단: 협력업체 마스터(${b.vendor.businessRegNo}) vs 홈택스/ECOUNT(${mismatched.join(", ")}). 협력업체 정보를 수정하세요.`,
          amountDiff: 0n,
        });
      }
    }

    if (!isTwoWay && b.ecountCount === 0 && (b.internalCount > 0 || b.hometaxCount > 0)) {
      exceptions.push({
        vendorKey: b.vendorKey,
        vendorName: b.vendorName,
        businessRegNo: b.businessRegNo,
        code: "MISSING_IN_ECOUNT",
        severity: "ERROR",
        message: `ECOUNT 월 구매현황에 누락되었습니다 (홈택스 ${formatWon(b.hometaxTotal)}, 내부 ${formatWon(b.internalTotal)}).`,
        amountDiff: -(b.hometaxTotal || b.internalTotal),
      });
    }

    const isBeforeBillingRequest =
      b.billingRequest &&
      (b.billingRequest.status === "UNREQUESTED" ||
        b.billingRequest.status === "IN_REVIEW" ||
        b.billingRequest.status === "READY");

    if (b.hometaxCount === 0 && (b.internalCount > 0 || b.ecountCount > 0)) {
      if (isBeforeBillingRequest) {
        exceptions.push({
          vendorKey: b.vendorKey,
          vendorName: b.vendorName,
          businessRegNo: b.businessRegNo,
          code: "BEFORE_BILLING_REQUEST",
          severity: "INFO",
          message: `발행 전: 아직 세금계산서 발행을 요청하지 않은 업체입니다 (내부 ${formatWon(b.internalTotal)}).`,
          amountDiff: 0n,
        });
      } else {
        exceptions.push({
          vendorKey: b.vendorKey,
          vendorName: b.vendorName,
          businessRegNo: b.businessRegNo,
          code: "MISSING_IN_HOMETAX",
          severity: "ERROR",
          message: isTwoWay
            ? `홈택스 매입 세금계산서가 누락되었습니다 (내부 ${formatWon(b.internalTotal)}).`
            : `홈택스 매입 세금계산서가 누락되었습니다 (ECOUNT ${formatWon(b.ecountTotal)}, 내부 ${formatWon(b.internalTotal)}).`,
          amountDiff: isTwoWay ? b.internalTotal : b.ecountTotal || b.internalTotal,
        });
      }
    }

    if (b.internalCount === 0 && (b.ecountCount > 0 || b.hometaxCount > 0)) {
      exceptions.push({
        vendorKey: b.vendorKey,
        vendorName: b.vendorName,
        businessRegNo: b.businessRegNo,
        code: "MISSING_IN_INTERNAL",
        severity: "ERROR",
        message: isTwoWay
          ? `내부 매입 부자재 명세에 누락되었습니다 (홈택스 ${formatWon(b.hometaxTotal)}).`
          : `내부 매입 부자재 명세에 누락되었습니다 (ECOUNT ${formatWon(b.ecountTotal)}, 홈택스 ${formatWon(b.hometaxTotal)}).`,
        amountDiff: isTwoWay ? -b.hometaxTotal : -(b.hometaxTotal || b.ecountTotal),
      });
    }

    // Check amount & VAT mismatches when sources are present
    const allPresent =
      b.internalCount > 0 && b.ecountCount > 0 && b.hometaxCount > 0;
    const ecountHometaxPresent = b.ecountCount > 0 && b.hometaxCount > 0;

    if (ecountHometaxPresent && diffEcountVsHometax !== 0n) {
      const supplySame = b.ecountSupply === b.hometaxSupply;
      exceptions.push({
        vendorKey: b.vendorKey,
        vendorName: b.vendorName,
        businessRegNo: b.businessRegNo,
        code: supplySame ? "VAT_MISMATCH" : "AMOUNT_MISMATCH",
        severity: "ERROR",
        message: supplySame
          ? `부가세 불일치: ECOUNT VAT ${formatWon(b.ecountVat)} vs 홈택스 VAT ${formatWon(b.hometaxVat)} (차이 ${formatWon(diffEcountVsHometax)})`
          : `ECOUNT(${formatWon(b.ecountTotal)}) vs 홈택스(${formatWon(b.hometaxTotal)}) 금액 불일치 (차이 ${formatWon(diffEcountVsHometax)})`,
        amountDiff: diffEcountVsHometax,
      });
    }

    if (b.internalCount > 0 && b.ecountCount > 0 && diffInternalVsEcount !== 0n) {
      const supplySame = b.internalSupply === b.ecountSupply;
      exceptions.push({
        vendorKey: b.vendorKey,
        vendorName: b.vendorName,
        businessRegNo: b.businessRegNo,
        code: supplySame ? "VAT_MISMATCH" : "AMOUNT_MISMATCH",
        severity: "ERROR",
        message: supplySame
          ? `내부 명세 vs ECOUNT 부가세 불일치: 내부 ${formatWon(b.internalVat)} vs ECOUNT ${formatWon(b.ecountVat)}`
          : `내부 명세(${formatWon(b.internalTotal)}) vs ECOUNT(${formatWon(b.ecountTotal)}) 금액 불일치 (차이 ${formatWon(diffInternalVsEcount)})`,
        amountDiff: diffInternalVsEcount,
      });
    }

    if (
      b.internalCount > 0 &&
      b.hometaxCount > 0 &&
      diffInternalVsHometax !== 0n &&
      !(allPresent && diffEcountVsHometax !== 0n && diffInternalVsEcount === 0n)
    ) {
      const supplySame = b.internalSupply === b.hometaxSupply;
      exceptions.push({
        vendorKey: b.vendorKey,
        vendorName: b.vendorName,
        businessRegNo: b.businessRegNo,
        code: supplySame ? "VAT_MISMATCH" : "AMOUNT_MISMATCH",
        severity: "ERROR",
        message: supplySame
          ? `내부 명세 vs 홈택스 부가세 불일치: 내부 ${formatWon(b.internalVat)} vs 홈택스 ${formatWon(b.hometaxVat)}`
          : `내부 명세(${formatWon(b.internalTotal)}) vs 홈택스(${formatWon(b.hometaxTotal)}) 금액 불일치 (차이 ${formatWon(diffInternalVsHometax)})`,
        amountDiff: diffInternalVsHometax,
      });
    }

    // Approval number validation (Item 3 & 조각 5 #3):
    if (b.hometaxMissingApprovalCount > 0) {
      exceptions.push({
        vendorKey: b.vendorKey,
        vendorName: b.vendorName,
        businessRegNo: b.businessRegNo,
        code: "MISSING_APPROVAL_NO",
        severity: "ERROR",
        message: `승인번호 누락 차단: 홈택스 매입 세금계산서 ${b.hometaxMissingApprovalCount}건에 승인번호가 없습니다.`,
        amountDiff: 0n,
      });
    }

    // 조각 3~5: 발행 요청 이후 변경 차단 및 확인된 계산서와 홈택스 비교
    if (b.billingRequest) {
      if (b.billingRequest.status === "CHANGED_AFTER_REQUEST") {
        exceptions.push({
          vendorKey: b.vendorKey,
          vendorName: b.vendorName,
          businessRegNo: b.businessRegNo,
          code: "BILLING_REQUEST_CHANGED",
          severity: "ERROR",
          message: `발행 요청 후 금액/내역 변경 감지: 기존 요청액(${formatWon(b.billingRequest.totalAmount)})과 현재 배분·명세가 달라졌습니다. 새 차수로 재요청해야 합니다.`,
          amountDiff: b.internalTotal - b.billingRequest.totalAmount,
        });
      }
      if (b.billingRequest.verifiedInvoices.length > 0 && b.hometaxCount > 0) {
        const htByAp = new Map(
          b.hometaxRawInvoices.filter((x) => x.approvalNo).map((x) => [x.approvalNo, x])
        );
        for (const vi of b.billingRequest.verifiedInvoices) {
          const normViAp = normalizeApprovalNo(vi.approvalNo);
          const ht = htByAp.get(normViAp);
          if (!ht) {
            exceptions.push({
              vendorKey: b.vendorKey,
              vendorName: b.vendorName,
              businessRegNo: b.businessRegNo,
              code: "BILLING_INVOICE_MISMATCH",
              severity: "ERROR",
              message: `확인된 세금계산서 승인번호(${vi.approvalNo})가 홈택스 매입 내역에 없습니다.`,
              amountDiff: 0n,
            });
          } else {
            const htDate = (ht.issueDate ?? "").replace(/[./]/g, "-").slice(0, 10);
            const viDate = vi.issueDate.replace(/[./]/g, "-").slice(0, 10);
            if (
              (htDate && viDate && htDate !== viDate) ||
              ht.supplyAmount !== vi.supplyAmount ||
              ht.vatAmount !== vi.vatAmount
            ) {
              exceptions.push({
                vendorKey: b.vendorKey,
                vendorName: b.vendorName,
                businessRegNo: b.businessRegNo,
                code: "BILLING_INVOICE_MISMATCH",
                severity: "ERROR",
                message: `홈택스 내역과 발행요청 확인 계산서(${vi.approvalNo})의 작성일 또는 금액이 다릅니다.`,
                amountDiff: (ht.supplyAmount + ht.vatAmount) - (vi.supplyAmount + vi.vatAmount),
              });
            }
          }
        }
      }
    }

    // 1) Duplicate approval number -> BLOCKING ERROR
    const reportedDupes = new Set<string>();
    for (const apNo of b.hometaxApprovalNos) {
      const cnt = hometaxApprovalCounts.get(apNo) ?? 0;
      if (cnt > 1 && !reportedDupes.has(apNo)) {
        reportedDupes.add(apNo);
        exceptions.push({
          vendorKey: b.vendorKey,
          vendorName: b.vendorName,
          businessRegNo: b.businessRegNo,
          code: "DUPLICATE_APPROVAL_NO",
          severity: "ERROR",
          message: `중복 승인번호 차단: ${apNo} (${cnt}건 중복 등록)`,
          amountDiff: 0n,
        });
      }
    }

    // 2) Evidence approval number missing from Hometax purchase list -> WARNING (no alphanumeric warning)
    for (const evApNo of b.evidenceApprovalNos) {
      if (!hometaxApprovalCounts.has(evApNo)) {
        exceptions.push({
          vendorKey: b.vendorKey,
          vendorName: b.vendorName,
          businessRegNo: b.businessRegNo,
          code: "APPROVAL_NO_NOT_IN_HOMETAX",
          severity: "WARNING",
          message: `증빙 승인번호(${evApNo})가 홈택스 매입 목록에 존재하지 않습니다.`,
          amountDiff: 0n,
        });
      }
    }

    // 2.5) Period mismatch check (귀속월 혼입 차단): issueDate YYYY-MM !== targetYearMonth -> ERROR
    if (params.targetYearMonth) {
      for (const dt of b.hometaxIssueDates) {
        const ym = extractYearMonth(dt);
        if (ym && ym !== params.targetYearMonth) {
          exceptions.push({
            vendorKey: b.vendorKey,
            vendorName: b.vendorName,
            businessRegNo: b.businessRegNo,
            code: "PERIOD_MISMATCH",
            severity: "ERROR",
            message: `귀속월 불일치 차단: 마감월(${params.targetYearMonth})에 타월 작성일자(${dt}) 세금계산서가 혼입되었습니다.`,
            amountDiff: 0n,
          });
        }
      }
    }

    // 3) Legacy buyer address detection (Item 4): INFO severity only (non-blocking notice)
    if (params.companyProfile && b.hometaxBuyerAddresses.length > 0) {
      const legacyTokens = [
        ...params.companyProfile.legacyAddressKeywords,
        ...params.companyProfile.previousAddresses,
      ]
        .map((t) => t.replace(/[\s,.\-()]+/g, "").toLowerCase())
        .filter(Boolean);

      const reportedLegacy = new Set<string>();
      for (const addr of b.hometaxBuyerAddresses) {
        const normAddr = addr.replace(/[\s,.\-()]+/g, "").toLowerCase();
        const isLegacy = legacyTokens.some((tok) => normAddr.includes(tok));
        if (isLegacy && !reportedLegacy.has(addr)) {
          reportedLegacy.add(addr);
          exceptions.push({
            vendorKey: b.vendorKey,
            vendorName: b.vendorName,
            businessRegNo: b.businessRegNo,
            code: "LEGACY_BUYER_ADDRESS",
            severity: "INFO",
            message: `구 사업장 주소 기재 감지 — 업체 주소 갱신 요청 알림 (기재: ${addr} → 현 기준: ${params.companyProfile.currentAddress})`,
            amountDiff: 0n,
          });
        }
      }
    }

    // T13: 무상 근거 없이 단가 0원/공란인 행은 자동 무상 확정 대신 미확인 경고로 남김
    if (b.unverifiedFreeItems.length > 0) {
      exceptions.push({
        vendorKey: b.vendorKey,
        vendorName: b.vendorName,
        businessRegNo: b.businessRegNo,
        code: "AMOUNT_MISMATCH",
        severity: "WARNING",
        message: `[단가 미확인·무상 근거 누락] 수량>0·단가 0/공란 행 ${b.unverifiedFreeItems.length}건 (${b.unverifiedFreeItems.slice(0, 3).join(", ")}). 무상 근거 또는 단가를 확인하세요.`,
        amountDiff: 0n,
      });
    }

    const hasError = exceptions.some((e) => e.severity === "ERROR");
    const status = hasError ? "EXCEPTION" : "MATCHED";

    vendorRows.push({
      vendorId: b.vendor?.id ?? null,
      vendorKey: b.vendorKey,
      vendorName: b.vendorName,
      businessRegNo: b.businessRegNo,
      taxType: b.taxType,
      internalCount: b.internalCount,
      internalSupply: b.internalSupply,
      internalVat: b.internalVat,
      internalTotal: b.internalTotal,
      ecountCount: b.ecountCount,
      ecountSupply: b.ecountSupply,
      ecountVat: b.ecountVat,
      ecountTotal: b.ecountTotal,
      hometaxCount: b.hometaxCount,
      hometaxSupply: b.hometaxSupply,
      hometaxVat: b.hometaxVat,
      hometaxTotal: b.hometaxTotal,
      diffEcountVsHometax,
      diffInternalVsEcount,
      diffInternalVsHometax,
      status,
      exceptions,
    });

    allExceptions.push(...exceptions);
  }

  // Sort vendors alphabetically in Korean locale
  vendorRows.sort((a, b) => a.vendorName.localeCompare(b.vendorName, "ko-KR"));

  let internalSupplyTotal = 0n;
  let internalVatTotal = 0n;
  let internalGrandTotal = 0n;
  let ecountSupplyTotal = 0n;
  let ecountVatTotal = 0n;
  let ecountGrandTotal = 0n;
  let hometaxSupplyTotal = 0n;
  let hometaxVatTotal = 0n;
  let hometaxGrandTotal = 0n;

  for (const row of vendorRows) {
    internalSupplyTotal += row.internalSupply;
    internalVatTotal += row.internalVat;
    internalGrandTotal += row.internalTotal;
    ecountSupplyTotal += row.ecountSupply;
    ecountVatTotal += row.ecountVat;
    ecountGrandTotal += row.ecountTotal;
    hometaxSupplyTotal += row.hometaxSupply;
    hometaxVatTotal += row.hometaxVat;
    hometaxGrandTotal += row.hometaxTotal;
  }

  const matchedCount = vendorRows.filter((v) => v.status === "MATCHED").length;
  const exceptionVendorCount = vendorRows.length - matchedCount;
  const unverifiedFreePriceCount = [...buckets.values()].reduce(
    (s, b) => s + b.unverifiedFreeItems.length,
    0
  );

  return {
    mode: effectiveMode,
    vendorCount: vendorRows.length,
    matchedCount,
    exceptionVendorCount,
    totalExceptions: allExceptions.length,
    internalSupplyTotal,
    internalVatTotal,
    internalGrandTotal,
    ecountSupplyTotal,
    ecountVatTotal,
    ecountGrandTotal,
    hometaxSupplyTotal,
    hometaxVatTotal,
    hometaxGrandTotal,
    vendors: vendorRows,
    exceptions: allExceptions,
    unverifiedFreePriceCount,
    r10ReceiptVerificationStatus: "NOT_VERIFIED_PHASE1",
    r10Notice: "1차 마감 범위: 발주·입고(R10) 미검증",
  };
}
