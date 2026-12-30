import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { readClosingEvidenceBytes } from "@/modules/evidence";
import { normalizeApprovalNo } from "@/modules/hometax";
import { getCompanyProfile, normalizeBizNoDigits } from "@/modules/master";
import {
  computeVendorBillingFingerprint,
  type VendorBillingLineFingerprintInput,
} from "./fingerprint";
import {
  mergeEvidenceBundlePdfs,
  type BuiltBundlePdf,
  type BundleInputDoc,
} from "./pdf-bundle";

export class BillingRequestError extends Error {
  constructor(
    public readonly code:
      | "PERIOD_LOCKED"
      | "VENDOR_NOT_FOUND"
      | "REQUEST_NOT_FOUND"
      | "UNCONFIRMED_LINES_REMAIN"
      | "EVIDENCE_REQUIRED"
      | "NO_BILLABLE_LINES"
      | "ALREADY_REQUESTED_UNCHANGED"
      | "REQUEST_CHANGED_AFTER_ISSUE"
      | "MISSING_APPROVAL_NO"
      | "DUPLICATE_APPROVAL_NO"
      | "ISSUE_MONTH_MISMATCH"
      | "SUPPLIER_BIZNO_MISMATCH"
      | "ORIGINAL_APPROVAL_NOT_FOUND"
      | "INVOICE_EVIDENCE_REQUIRED"
      | "INVOICE_AMOUNT_MISMATCH"
      | "BUNDLE_INCOMPLETE",
    message: string,
    public readonly status: number = 409
  ) {
    super(message);
    this.name = "BillingRequestError";
  }
}

export type LiveVendorBillingStatus =
  | "IN_REVIEW"
  | "READY"
  | "REQUESTED"
  | "CHANGED_AFTER_REQUEST"
  | "INVOICE_VERIFIED";

export interface BillingRequestLineSnapshot {
  rawItemName: string;
  standardItemName: string | null;
  spec: string | null;
  unit: string;
  qty: string;
  unitPrice: string;
  supplyAmount: string;
  taxType: string;
  poNumber: string | null;
  poLineCode: string | null;
}

export interface VendorBillingOverviewItem {
  vendorId: string;
  vendorName: string;
  businessRegNo: string;
  taxType: string;
  billingBasis: string;
  totalLineCount: number;
  paidLineCount: number;
  pendingLineCount: number;
  pendingReasons: string[];
  supportingEvidenceCount: number;
  taxInvoiceEvidenceCount: number;
  supplyAmount: bigint;
  vatAmount: bigint;
  totalAmount: bigint;
  status: LiveVendorBillingStatus;
  isPostIssuedReview: boolean;
  nextAction: string;
  currentFingerprint: string;
  latestRequest: {
    id: string;
    roundNo: number;
    status: LiveVendorBillingStatus;
    isPostIssuedReview: boolean;
    supplyAmount: bigint;
    vatAmount: bigint;
    totalAmount: bigint;
    requestMessage: string;
    requestedBy: string;
    requestedAt: string;
    verifiedBy: string | null;
    verifiedAt: string | null;
    invoices: Array<{
      id: string;
      approvalNo: string;
      originalApprovalNo: string | null;
      issueDate: string;
      supplyAmount: bigint;
      vatAmount: bigint;
      totalAmount: bigint;
      evidenceId: string;
      warnings: string[];
    }>;
  } | null;
}

async function assertMonthUnlocked(
  yearMonth: string,
  db: Pick<typeof prisma, "closingPeriod"> = prisma
) {
  const period = await db.closingPeriod.findUnique({
    where: { yearMonth },
    select: { status: true },
  });
  if (period && (period.status === "CLOSED" || period.status === "APPROVED")) {
    throw new BillingRequestError(
      "PERIOD_LOCKED",
      `확정된 마감월(${yearMonth})의 발행 요청 및 세금계산서 확인 내역은 변경할 수 없습니다.`,
      409
    );
  }
}

function extractYearMonth(rawDate: string): string | null {
  const cleaned = rawDate.trim().replace(/[./]/g, "-");
  const m = cleaned.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${m[1]}-${String(month).padStart(2, "0")}`;
}

export function buildBillingRequestMessage(input: {
  vendorName: string;
  yearMonth: string;
  supplyAmount: bigint;
  vatAmount: bigint;
  totalAmount: bigint;
  currentAddress: string;
  receiverEmail: string | null;
  isPostIssuedReview?: boolean;
}): string {
  const [y, m] = input.yearMonth.split("-");
  const header = input.isPostIssuedReview
    ? `[웨트러스트] ${y}년 ${Number(m)}월 매입 세금계산서 사후 점검 안내 (${input.vendorName})`
    : `[웨트러스트] ${y}년 ${Number(m)}월 매입 세금계산서 발행 요청 (${input.vendorName})`;
  return [
    header,
    `- 공급자: ${input.vendorName}`,
    `- 작성 귀속월: ${input.yearMonth}`,
    `- 공급가액: ${input.supplyAmount.toLocaleString("ko-KR")}원`,
    `- 부가세액: ${input.vatAmount.toLocaleString("ko-KR")}원`,
    `- 합계금액: ${input.totalAmount.toLocaleString("ko-KR")}원`,
    `- 공급받는자 주소(현 사업장): ${input.currentAddress}`,
    `- 세금계산서 수신 메일: ${input.receiverEmail || "미설정"}`,
  ].join("\n");
}

interface EvaluatedVendorData {
  overview: VendorBillingOverviewItem;
  lineSnapshots: BillingRequestLineSnapshot[];
}

async function evaluateAllVendorsForMonth(
  yearMonth: string,
  db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<EvaluatedVendorData[]> {
  const [statementLines, evidences, requests, hometaxInPeriod] = await Promise.all([
    db.statementLine.findMany({
      where: { yearMonth },
      include: {
        statement: { include: { vendor: true } },
        allocations: {
          include: {
            poLine: { include: { order: { select: { poNumber: true } } } },
          },
          orderBy: { id: "asc" },
        },
      },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    }),
    db.closingEvidence.findMany({
      where: { yearMonth },
      orderBy: [{ sortOrder: "asc" }, { uploadedAt: "asc" }],
    }),
    db.billingRequest.findMany({
      where: { yearMonth },
      include: { invoices: { orderBy: { verifiedAt: "asc" } } },
      orderBy: [{ roundNo: "desc" }],
    }),
    db.closingPeriod.findUnique({
      where: { yearMonth },
      select: {
        hometaxInvoices: { select: { vendorId: true, supplierBizNo: true } },
      },
    }),
  ]);

  const vendorMap = new Map<
    string,
    {
      id: string;
      name: string;
      businessRegNo: string;
      businessRegNoDigits: string;
      taxType: string;
      billingBasis: string;
      lines: typeof statementLines;
    }
  >();

  for (const sl of statementLines) {
    const v = sl.statement.vendor;
    if (!v) continue;
    let entry = vendorMap.get(v.id);
    if (!entry) {
      entry = {
        id: v.id,
        name: v.name,
        businessRegNo: v.businessRegNo,
        businessRegNoDigits: v.businessRegNoDigits,
        taxType: v.taxType,
        billingBasis: v.billingBasis,
        lines: [],
      };
      vendorMap.set(v.id, entry);
    }
    entry.lines.push(sl);
  }

  // Also include vendors that already have a BillingRequest in this month even if statement lines were later removed
  const missingReqVendorIds = [
    ...new Set(requests.map((r) => r.vendorId).filter((id) => !vendorMap.has(id))),
  ];
  if (missingReqVendorIds.length > 0) {
    const extraVendors = await db.vendor.findMany({
      where: { id: { in: missingReqVendorIds } },
    });
    for (const v of extraVendors) {
      vendorMap.set(v.id, {
        id: v.id,
        name: v.name,
        businessRegNo: v.businessRegNo,
        businessRegNoDigits: v.businessRegNoDigits,
        taxType: v.taxType,
        billingBasis: v.billingBasis,
        lines: [],
      });
    }
  }

  const hometaxVendorIds = new Set<string>();
  const hometaxBizDigits = new Set<string>();
  for (const ht of hometaxInPeriod?.hometaxInvoices ?? []) {
    if (ht.vendorId) hometaxVendorIds.add(ht.vendorId);
    const d = normalizeBizNoDigits(ht.supplierBizNo);
    if (d) hometaxBizDigits.add(d);
  }

  const out: EvaluatedVendorData[] = [];

  for (const v of [...vendorMap.values()].sort((a, b) => a.name.localeCompare(b.name, "ko-KR"))) {
    const vendorEvidences = evidences.filter((e) => e.vendorId === v.id);
    const supportingEvidenceCount = vendorEvidences.filter((e) => e.kind !== "TAX_INVOICE").length;
    const taxInvoiceEvidenceCount = vendorEvidences.filter((e) => e.kind === "TAX_INVOICE").length;

    const latestReq = requests.find((r) => r.vendorId === v.id) ?? null;

    let pendingLineCount = 0;
    let paidLineCount = 0;
    const pendingReasonSet = new Set<string>();
    let taxableSupply = 0n;
    let zeroOrExemptSupply = 0n;
    const lineSnapshots: BillingRequestLineSnapshot[] = [];
    const fpInputs: VendorBillingLineFingerprintInput[] = [];

    for (const sl of v.lines) {
      const allocs = sl.allocations;
      fpInputs.push({
        statementLineId: sl.id,
        rawItemName: sl.rawItemName,
        billedQty: String(sl.billedQty),
        billedUnitPrice: String(sl.billedUnitPrice),
        billedSupplyAmount: sl.billedSupplyAmount,
        billedVatAmount: sl.billedVatAmount,
        taxType: sl.taxType,
        paymentType: sl.paymentType,
        unitPriceBlank: sl.unitPriceBlank,
        allocations: allocs.map((a) => ({
          poLineId: a.poLineId,
          status: a.status,
          allocatedSupplyAmount: a.allocatedSupplyAmount,
          remainingQtyAction: a.remainingQtyAction,
        })),
      });

      const hasNoAlloc = allocs.length === 0;
      const hasProposed = allocs.some((a) => a.status === "PROPOSED");
      const hasUnchosenRemaining = allocs.some(
        (a) =>
          (a.status === "AUTO" || a.status === "CONFIRMED" || a.status === "PROPOSED") &&
          a.reasons.includes("REMAINING_QTY_DECISION_NEEDED") &&
          !a.remainingQtyAction
      );
      const hasUnresolvedBlankPrice =
        sl.unitPriceBlank && !allocs.some((a) => a.status === "CONFIRMED" || a.status === "REJECTED");

      if (hasNoAlloc || hasProposed || hasUnchosenRemaining || hasUnresolvedBlankPrice) {
        pendingLineCount += 1;
        if (hasUnresolvedBlankPrice) pendingReasonSet.add("단가 공란 무상/유상 미선택");
        else if (hasUnchosenRemaining) pendingReasonSet.add("잔량 종료·유지 미선택");
        else if (hasNoAlloc) pendingReasonSet.add("배분 미실행");
        else pendingReasonSet.add("배분 확인 필요");
        continue;
      }

      const activeAllocs = allocs.filter((a) => a.status === "AUTO" || a.status === "CONFIRMED");
      if (activeAllocs.length === 0 || sl.paymentType === "FREE") {
        continue;
      }

      paidLineCount += 1;
      const lineSupply = activeAllocs.reduce((s, a) => s + a.allocatedSupplyAmount, 0n);
      const effectiveTaxType =
        v.taxType === "ZERO_RATED" || sl.taxType === "ZERO_RATED"
          ? "ZERO_RATED"
          : v.taxType === "EXEMPT" || sl.taxType === "EXEMPT"
            ? "EXEMPT"
            : "TAXABLE";

      if (effectiveTaxType === "TAXABLE") {
        taxableSupply += lineSupply;
      } else {
        zeroOrExemptSupply += lineSupply;
      }

      const firstPo = activeAllocs[0]?.poLine;
      lineSnapshots.push({
        rawItemName: sl.rawItemName,
        standardItemName: sl.standardItemName,
        spec: sl.spec,
        unit: sl.unit,
        qty: String(sl.billedQty),
        unitPrice: String(sl.billedUnitPrice),
        supplyAmount: lineSupply.toString(),
        taxType: effectiveTaxType,
        poNumber: firstPo?.order?.poNumber ?? null,
        poLineCode: firstPo?.lineCode ?? null,
      });
    }

    const supplyAmount = taxableSupply + zeroOrExemptSupply;
    // 업체별 과세 공급가액 합계 × 10% 원 미만 절사 (영세율/면세는 0원)
    const vatAmount = taxableSupply / 10n;
    const totalAmount = supplyAmount + vatAmount;
    const currentFingerprint = computeVendorBillingFingerprint(fpInputs);

    const alreadyHasIssuedTaxInvoice =
      hometaxVendorIds.has(v.id) ||
      hometaxBizDigits.has(v.businessRegNoDigits) ||
      taxInvoiceEvidenceCount > 0;

    let status: LiveVendorBillingStatus;
    let isPostIssuedReview = latestReq?.isPostIssuedReview ?? alreadyHasIssuedTaxInvoice;
    let nextAction: string;

    if (latestReq) {
      const changed =
        latestReq.status === "CHANGED_AFTER_REQUEST" ||
        latestReq.sourceFingerprint !== currentFingerprint;
      if (changed) {
        status = "CHANGED_AFTER_REQUEST";
        nextAction = "요청 후 금액·내역 변경됨 — 확인 후 새 차수로 재요청 필요";
      } else if (latestReq.status === "INVOICE_VERIFIED") {
        status = "INVOICE_VERIFIED";
        nextAction = "세금계산서 확인 완료";
      } else {
        status = "REQUESTED";
        nextAction = "세금계산서 수령 및 승인번호·파일 확인 필요";
      }
    } else if (
      pendingLineCount === 0 &&
      supportingEvidenceCount >= 1 &&
      paidLineCount > 0 &&
      totalAmount > 0n
    ) {
      status = "READY";
      nextAction = isPostIssuedReview
        ? "사후 점검 발행 요청 기록 가능"
        : "세금계산서 발행 요청 가능";
    } else {
      status = "IN_REVIEW";
      const todos: string[] = [];
      if (v.lines.length === 0) todos.push("명세서 업로드");
      else if (pendingLineCount === 0 && (paidLineCount === 0 || totalAmount <= 0n)) {
        todos.push("무상·청구 제외 품목만 있음 (발행 요청 불필요)");
      } else {
        if (pendingLineCount > 0) todos.push(`확인 필요 ${pendingLineCount}줄 처리`);
        if (supportingEvidenceCount === 0) todos.push("근거 증빙 1개 이상 첨부");
      }
      nextAction = todos.join(" · ") || "내역 검토 필요";
    }

    out.push({
      overview: {
        vendorId: v.id,
        vendorName: v.name,
        businessRegNo: v.businessRegNo,
        taxType: v.taxType,
        billingBasis: v.billingBasis,
        totalLineCount: v.lines.length,
        paidLineCount,
        pendingLineCount,
        pendingReasons: [...pendingReasonSet],
        supportingEvidenceCount,
        taxInvoiceEvidenceCount,
        supplyAmount,
        vatAmount,
        totalAmount,
        status,
        isPostIssuedReview,
        nextAction,
        currentFingerprint,
        latestRequest: latestReq
          ? {
              id: latestReq.id,
              roundNo: latestReq.roundNo,
              status,
              isPostIssuedReview: latestReq.isPostIssuedReview,
              supplyAmount: latestReq.supplyAmount,
              vatAmount: latestReq.vatAmount,
              totalAmount: latestReq.totalAmount,
              requestMessage: latestReq.requestMessage,
              requestedBy: latestReq.requestedBy,
              requestedAt: latestReq.requestedAt.toISOString(),
              verifiedBy: latestReq.verifiedBy,
              verifiedAt: latestReq.verifiedAt ? latestReq.verifiedAt.toISOString() : null,
              invoices: latestReq.invoices.map((inv) => ({
                id: inv.id,
                approvalNo: inv.approvalNo,
                originalApprovalNo: inv.originalApprovalNo,
                issueDate: inv.issueDate,
                supplyAmount: inv.supplyAmount,
                vatAmount: inv.vatAmount,
                totalAmount: inv.totalAmount,
                evidenceId: inv.evidenceId,
                warnings: Array.isArray(inv.warningsJson) ? (inv.warningsJson as string[]) : [],
              })),
            }
          : null,
      },
      lineSnapshots,
    });
  }

  return out;
}

export async function listVendorBillingOverviews(
  yearMonth: string
): Promise<VendorBillingOverviewItem[]> {
  // Persist CHANGED_AFTER_REQUEST audit transition if any active request's fingerprint drifted
  const evaluated = await evaluateAllVendorsForMonth(yearMonth);
  const period = await prisma.closingPeriod.findUnique({
    where: { yearMonth },
    select: { status: true },
  });
  const isLocked = period?.status === "CLOSED" || period?.status === "APPROVED";

  if (!isLocked) {
    for (const item of evaluated) {
      const latest = item.overview.latestRequest;
      if (!latest) continue;
      const dbReq = await prisma.billingRequest.findUnique({
        where: { id: latest.id },
        select: { status: true, sourceFingerprint: true },
      });
      if (
        dbReq &&
        dbReq.status !== "CHANGED_AFTER_REQUEST" &&
        dbReq.sourceFingerprint !== item.overview.currentFingerprint
      ) {
        await prisma.$transaction([
          prisma.billingRequest.update({
            where: { id: latest.id },
            data: { status: "CHANGED_AFTER_REQUEST" },
          }),
          prisma.billingRequestEvent.create({
            data: {
              billingRequestId: latest.id,
              fromStatus: dbReq.status,
              toStatus: "CHANGED_AFTER_REQUEST",
              reason: "발행 요청 후 배분 또는 명세 내역·금액 변경 감지",
              actor: "system:fingerprint-guard",
            },
          }),
        ]);
      }
    }
  }

  return evaluated.map((e) => e.overview);
}

/**
 * 조각 3 #1~#6:
 * 요청 가능(확인 필요 0줄 · 근거 증빙 1개 이상)인 업체들을 일괄 또는 선택하여 발행 요청을 생성한다.
 * - 요청 당시 줄 스냅숏·공급가·세액·합계를 불변 복사해 저장한다 (외래키 연결 없음).
 * - 요청 후 변경된 업체는 새 차수(roundNo + 1)로 재요청한다.
 */
export async function issueBillingRequests(params: {
  yearMonth: string;
  vendorIds?: string[];
  allReady?: boolean;
  reason?: string;
  actor: string;
}) {
  await assertMonthUnlocked(params.yearMonth);
  const companyProfile = await getCompanyProfile();

  return prisma.$transaction(async (tx) => {
    await assertMonthUnlocked(params.yearMonth, tx);
    const evaluated = await evaluateAllVendorsForMonth(params.yearMonth, tx);
    const byVendorId = new Map(evaluated.map((e) => [e.overview.vendorId, e]));

    let targetVendors: EvaluatedVendorData[];
    if (params.allReady) {
      targetVendors = evaluated.filter(
        (e) =>
          e.overview.status === "READY" ||
          (e.overview.status === "CHANGED_AFTER_REQUEST" &&
            e.overview.pendingLineCount === 0 &&
            e.overview.supportingEvidenceCount >= 1)
      );
      if (targetVendors.length === 0) {
        throw new BillingRequestError(
          "NO_BILLABLE_LINES",
          "발행 요청 가능(확인 필요 0줄 · 증빙 1개 이상) 상태인 업체가 없습니다.",
          409
        );
      }
    } else {
      const ids = [...new Set(params.vendorIds ?? [])];
      if (ids.length === 0) {
        throw new BillingRequestError("NO_BILLABLE_LINES", "발행 요청할 업체를 선택하세요.", 400);
      }
      targetVendors = ids.map((id) => {
        const found = byVendorId.get(id);
        if (!found) {
          throw new BillingRequestError(
            "VENDOR_NOT_FOUND",
            `해당 월 명세서에 업체(${id}) 내역이 없습니다.`,
            404
          );
        }
        return found;
      });
    }

    const createdRequests = [];

    for (const target of targetVendors) {
      const ov = target.overview;
      if (ov.totalLineCount === 0) {
        throw new BillingRequestError(
          "NO_BILLABLE_LINES",
          `${ov.vendorName}: 업로드된 명세서 내역이 없습니다.`,
          409
        );
      }
      if (ov.pendingLineCount > 0) {
        throw new BillingRequestError(
          "UNCONFIRMED_LINES_REMAIN",
          `${ov.vendorName}: 확인하지 않은 줄이 ${ov.pendingLineCount}건 남아 있어 발행을 요청할 수 없습니다 (${ov.pendingReasons.join(", ")}).`,
          409
        );
      }
      if (ov.paidLineCount === 0 || ov.totalAmount <= 0n) {
        throw new BillingRequestError(
          "NO_BILLABLE_LINES",
          `${ov.vendorName}: 유상 청구 금액이 0원(무상 품목만 존재)이어서 세금계산서 발행 요청을 생성할 수 없습니다.`,
          409
        );
      }
      if (ov.supportingEvidenceCount < 1) {
        throw new BillingRequestError(
          "EVIDENCE_REQUIRED",
          `${ov.vendorName}: 근거 증빙(거래명세서·마감표 등)이 최소 1개 이상 첨부되어야 발행을 요청할 수 있습니다.`,
          409
        );
      }
      if (
        ov.latestRequest &&
        (ov.status === "REQUESTED" || ov.status === "INVOICE_VERIFIED")
      ) {
        throw new BillingRequestError(
          "ALREADY_REQUESTED_UNCHANGED",
          `${ov.vendorName}: 이미 ${ov.latestRequest.roundNo}차 발행 요청이 유효합니다(변경 없음).`,
          409
        );
      }

      // Mark previous drifted request explicitly as CHANGED_AFTER_REQUEST if needed
      if (ov.latestRequest) {
        await tx.billingRequest.updateMany({
          where: {
            id: ov.latestRequest.id,
            status: { not: "CHANGED_AFTER_REQUEST" },
          },
          data: { status: "CHANGED_AFTER_REQUEST" },
        });
      }

      const nextRound = (ov.latestRequest?.roundNo ?? 0) + 1;
      const msg = buildBillingRequestMessage({
        vendorName: ov.vendorName,
        yearMonth: params.yearMonth,
        supplyAmount: ov.supplyAmount,
        vatAmount: ov.vatAmount,
        totalAmount: ov.totalAmount,
        currentAddress:
          companyProfile?.currentAddress ??
          "서울특별시 강남구 역삼로 17길 51, 5층 (역삼동, 미드타운센터)",
        receiverEmail: companyProfile?.receiverEmail ?? null,
        isPostIssuedReview: ov.isPostIssuedReview,
      });

      const reasonText =
        params.reason?.trim() ||
        (nextRound > 1
          ? `${nextRound}차 재요청 (변경 내역 반영)`
          : ov.isPostIssuedReview
            ? "기발행 계산서 사후 점검 요청 등록"
            : "1차 세금계산서 발행 요청");

      const created = await tx.billingRequest.create({
        data: {
          vendorId: ov.vendorId,
          yearMonth: params.yearMonth,
          roundNo: nextRound,
          status: "REQUESTED",
          isPostIssuedReview: ov.isPostIssuedReview,
          sourceFingerprint: ov.currentFingerprint,
          supplyAmount: ov.supplyAmount,
          vatAmount: ov.vatAmount,
          totalAmount: ov.totalAmount,
          lineSnapshotJson: target.lineSnapshots as unknown as Prisma.InputJsonValue,
          requestMessage: msg,
          requestedBy: params.actor,
          events: {
            create: {
              fromStatus: ov.latestRequest ? "CHANGED_AFTER_REQUEST" : "READY",
              toStatus: "REQUESTED",
              reason: reasonText,
              actor: params.actor,
            },
          },
        },
        include: { events: true, invoices: true },
      });

      createdRequests.push(created);
    }

    return createdRequests;
  });
}

export interface VerifyInvoiceInputItem {
  approvalNo: string;
  originalApprovalNo?: string | null;
  issueDate: string;
  supplyAmount: bigint;
  vatAmount: bigint;
  supplierBizNo: string;
  buyerAddress?: string | null;
  evidenceId: string;
}

/**
 * 조각 4 #1~#4:
 * 세금계산서(단일 또는 원본+수정계산서 순액) 검증 및 연결.
 * - 차단: 요청 후 변경 상태, 금액 1원 차이, 승인번호 없음·중복, 작성월 불일치, 사업자번호 불일치
 * - 안내(INFO): 구 사업장 주소, 영세율 근거 서류 미첨부
 */
export async function verifyBillingRequestInvoices(params: {
  billingRequestId: string;
  invoices: VerifyInvoiceInputItem[];
  actor: string;
}) {
  if (params.invoices.length === 0) {
    throw new BillingRequestError("MISSING_APPROVAL_NO", "검증할 세금계산서 정보를 입력하세요.", 400);
  }

  const companyProfile = await getCompanyProfile();

  // Persist CHANGED_AFTER_REQUEST outside the rolled-back verification tx so drift audit history is never lost!
  const preReq = await prisma.billingRequest.findUnique({
    where: { id: params.billingRequestId },
    select: { id: true, vendorId: true, yearMonth: true, status: true, sourceFingerprint: true },
  });
  if (!preReq) {
    throw new BillingRequestError("REQUEST_NOT_FOUND", "발행 요청을 찾을 수 없습니다.", 404);
  }
  await assertMonthUnlocked(preReq.yearMonth);

  const preEvaluated = await evaluateAllVendorsForMonth(preReq.yearMonth);
  const preLiveVendor = preEvaluated.find((e) => e.overview.vendorId === preReq.vendorId);
  const preLatest = await prisma.billingRequest.findFirst({
    where: { vendorId: preReq.vendorId, yearMonth: preReq.yearMonth },
    orderBy: { roundNo: "desc" },
    select: { id: true },
  });

  if (
    preLatest?.id !== preReq.id ||
    preReq.status === "CHANGED_AFTER_REQUEST" ||
    !preLiveVendor ||
    preLiveVendor.overview.currentFingerprint !== preReq.sourceFingerprint
  ) {
    if (preReq.status !== "CHANGED_AFTER_REQUEST") {
      await prisma.$transaction([
        prisma.billingRequest.update({
          where: { id: preReq.id },
          data: { status: "CHANGED_AFTER_REQUEST" },
        }),
        prisma.billingRequestEvent.create({
          data: {
            billingRequestId: preReq.id,
            fromStatus: preReq.status,
            toStatus: "CHANGED_AFTER_REQUEST",
            reason: "계산서 확인 시점 배분·명세 변경 감지",
            actor: params.actor,
          },
        }),
      ]);
    }
    throw new BillingRequestError(
      "REQUEST_CHANGED_AFTER_ISSUE",
      "발행 요청 이후 배분 또는 명세 내역이 변경되었습니다. 새 차수로 다시 발행 요청한 뒤 계산서를 확인하세요.",
      409
    );
  }

  return prisma.$transaction(async (tx) => {
    const req = await tx.billingRequest.findUnique({
      where: { id: params.billingRequestId },
      include: {
        vendor: true,
        invoices: true,
      },
    });
    if (!req) {
      throw new BillingRequestError("REQUEST_NOT_FOUND", "발행 요청을 찾을 수 없습니다.", 404);
    }

    await assertMonthUnlocked(req.yearMonth, tx);

    // Live drift check: block verification if statement/allocations changed by even 1원 after request!
    const evaluated = await evaluateAllVendorsForMonth(req.yearMonth, tx);
    const liveVendor = evaluated.find((e) => e.overview.vendorId === req.vendorId);
    const latestForVendor = await tx.billingRequest.findFirst({
      where: { vendorId: req.vendorId, yearMonth: req.yearMonth },
      orderBy: { roundNo: "desc" },
      select: { id: true },
    });

    if (
      latestForVendor?.id !== req.id ||
      req.status === "CHANGED_AFTER_REQUEST" ||
      !liveVendor ||
      liveVendor.overview.currentFingerprint !== req.sourceFingerprint
    ) {
      if (req.status !== "CHANGED_AFTER_REQUEST") {
        await tx.billingRequest.update({
          where: { id: req.id },
          data: { status: "CHANGED_AFTER_REQUEST" },
        });
        await tx.billingRequestEvent.create({
          data: {
            billingRequestId: req.id,
            fromStatus: req.status,
            toStatus: "CHANGED_AFTER_REQUEST",
            reason: "계산서 확인 시점 배분·명세 변경 감지",
            actor: params.actor,
          },
        });
      }
      throw new BillingRequestError(
        "REQUEST_CHANGED_AFTER_ISSUE",
        "발행 요청 이후 배분 또는 명세 내역이 변경되었습니다. 새 차수로 다시 발행 요청한 뒤 계산서를 확인하세요.",
        409
      );
    }

    const vendorEvidences = await tx.closingEvidence.findMany({
      where: { vendorId: req.vendorId, yearMonth: req.yearMonth },
    });
    const evidenceById = new Map(vendorEvidences.map((e) => [e.id, e]));
    const hasZeroRatedSupportingDoc = vendorEvidences.some(
      (e) => e.kind === "SUB_EVIDENCE" || e.kind === "OTHER"
    );

    const legacyTokens = [
      ...(companyProfile?.legacyAddressKeywords ?? []),
      ...(companyProfile?.previousAddresses ?? []),
    ]
      .map((t) => t.replace(/[\s,.\-()]+/g, "").toLowerCase())
      .filter(Boolean);

    const seenApprovalsInBatch = new Set<string>();
    const existingApprovalsOnThisReq = new Set(req.invoices.map((i) => i.approvalNo));

    const prepared = [];

    for (const inv of params.invoices) {
      const normAp = normalizeApprovalNo(inv.approvalNo);
      if (!normAp) {
        throw new BillingRequestError(
          "MISSING_APPROVAL_NO",
          "세금계산서 승인번호는 필수입니다.",
          400
        );
      }
      if (seenApprovalsInBatch.has(normAp)) {
        throw new BillingRequestError(
          "DUPLICATE_APPROVAL_NO",
          `중복된 승인번호입니다: ${inv.approvalNo}`,
          409
        );
      }
      seenApprovalsInBatch.add(normAp);

      const dupInDb = await tx.billingRequestInvoice.findUnique({
        where: { approvalNo: normAp },
      });
      if (dupInDb) {
        throw new BillingRequestError(
          "DUPLICATE_APPROVAL_NO",
          `이미 등록된 세금계산서 승인번호입니다: ${inv.approvalNo}`,
          409
        );
      }

      const issueYm = extractYearMonth(inv.issueDate);
      if (!issueYm || issueYm !== req.yearMonth) {
        throw new BillingRequestError(
          "ISSUE_MONTH_MISMATCH",
          `작성일(${inv.issueDate})의 귀속월이 요청월(${req.yearMonth})과 일치하지 않습니다.`,
          409
        );
      }

      const supplierDigits = normalizeBizNoDigits(inv.supplierBizNo);
      if (!supplierDigits || supplierDigits !== req.vendor.businessRegNoDigits) {
        throw new BillingRequestError(
          "SUPPLIER_BIZNO_MISMATCH",
          `공급자 사업자번호(${inv.supplierBizNo})가 협력업체(${req.vendor.businessRegNo})와 일치하지 않습니다.`,
          409
        );
      }

      const ev = evidenceById.get(inv.evidenceId);
      if (!ev || ev.kind !== "TAX_INVOICE") {
        throw new BillingRequestError(
          "INVOICE_EVIDENCE_REQUIRED",
          "해당 업체·월의 세금계산서(TAX_INVOICE) 증빙 파일을 연결해야 합니다.",
          400
        );
      }

      const normOrig = inv.originalApprovalNo
        ? normalizeApprovalNo(inv.originalApprovalNo)
        : null;

      const warnings: string[] = [];
      if (inv.buyerAddress) {
        const normAddr = inv.buyerAddress.replace(/[\s,.\-()]+/g, "").toLowerCase();
        if (legacyTokens.some((tok) => normAddr.includes(tok))) {
          warnings.push(
            `LEGACY_BUYER_ADDRESS: 이전 사업장 주소 기재 (${inv.buyerAddress} → 현 주소: ${companyProfile?.currentAddress ?? "서울특별시 강남구 역삼로 17길 51, 5층"})`
          );
        }
      }
      if (inv.supplyAmount > 0n && inv.vatAmount === 0n && !hasZeroRatedSupportingDoc) {
        warnings.push(
          "ZERO_RATED_NO_SUPPORTING_DOC: 영세율 세금계산서의 하위 근거 서류(영세율 첨부서류)가 증빙에 없습니다."
        );
      }

      prepared.push({
        normAp,
        normOrig,
        issueDate: inv.issueDate.trim().replace(/[./]/g, "-"),
        supplyAmount: inv.supplyAmount,
        vatAmount: inv.vatAmount,
        totalAmount: inv.supplyAmount + inv.vatAmount,
        supplierBizNo: inv.supplierBizNo.trim(),
        buyerAddress: inv.buyerAddress?.trim() || null,
        evidenceId: ev.id,
        warnings,
      });
    }

    // Verify amended invoice originalApprovalNo linkage
    const allKnownApprovals = new Set([
      ...existingApprovalsOnThisReq,
      ...prepared.map((p) => p.normAp),
    ]);
    for (const p of prepared) {
      if (p.normOrig && !allKnownApprovals.has(p.normOrig)) {
        throw new BillingRequestError(
          "ORIGINAL_APPROVAL_NOT_FOUND",
          `수정세금계산서의 원 승인번호(${p.normOrig})가 확인 대상 계산서 목록에 없습니다.`,
          409
        );
      }
    }

    // Compare net sum (existing invoices on this request + newly submitted invoices) against request snapshot
    const netSupply =
      req.invoices.reduce((s, i) => s + i.supplyAmount, 0n) +
      prepared.reduce((s, i) => s + i.supplyAmount, 0n);
    const netVat =
      req.invoices.reduce((s, i) => s + i.vatAmount, 0n) +
      prepared.reduce((s, i) => s + i.vatAmount, 0n);

    if (netSupply !== req.supplyAmount || netVat !== req.vatAmount) {
      throw new BillingRequestError(
        "INVOICE_AMOUNT_MISMATCH",
        `세금계산서 순액(공급가 ${netSupply.toLocaleString("ko-KR")}원 / 세액 ${netVat.toLocaleString("ko-KR")}원)이 발행 요청액(공급가 ${req.supplyAmount.toLocaleString("ko-KR")}원 / 세액 ${req.vatAmount.toLocaleString("ko-KR")}원)과 일치하지 않습니다.`,
        409
      );
    }

    for (const p of prepared) {
      await tx.billingRequestInvoice.create({
        data: {
          billingRequestId: req.id,
          vendorId: req.vendorId,
          yearMonth: req.yearMonth,
          approvalNo: p.normAp,
          originalApprovalNo: p.normOrig,
          issueDate: p.issueDate,
          supplyAmount: p.supplyAmount,
          vatAmount: p.vatAmount,
          totalAmount: p.totalAmount,
          supplierBizNo: p.supplierBizNo,
          buyerAddress: p.buyerAddress,
          evidenceId: p.evidenceId,
          warningsJson: p.warnings as unknown as Prisma.InputJsonValue,
          verifiedBy: params.actor,
        },
      });
    }

    const updated = await tx.billingRequest.update({
      where: { id: req.id },
      data: {
        status: "INVOICE_VERIFIED",
        verifiedBy: params.actor,
        verifiedAt: new Date(),
      },
      include: {
        invoices: { orderBy: { verifiedAt: "asc" } },
        events: { orderBy: { createdAt: "asc" } },
      },
    });

    await tx.billingRequestEvent.create({
      data: {
        billingRequestId: req.id,
        fromStatus: req.status,
        toStatus: "INVOICE_VERIFIED",
        reason: `세금계산서 확인 완료 (${prepared.map((p) => p.normAp).join(", ")})`,
        actor: params.actor,
      },
    });

    return updated;
  });
}

/**
 * 조각 4 #5 & 5장 #10:
 * 월별 증빙 묶음 PDF 생성:
 * - 업체명(가나다) 순서대로 [근거 증빙(sortOrder 순) → 확인된 세금계산서] 순서로 병합한다.
 * - 최종본(preview=false): 모든 업체가 INVOICE_VERIFIED여야 하며 미완료 업체가 있으면 409 BUNDLE_INCOMPLETE.
 * - 미리보기(preview=true): 미완료 상태여도 생성하되 첫 페이지에 '미완료(PREVIEW)' 표지를 붙인다.
 */
export async function buildMonthlyBillingBundlePdf(params: {
  yearMonth: string;
  preview?: boolean;
}): Promise<BuiltBundlePdf> {
  const overviews = await listVendorBillingOverviews(params.yearMonth);
  const billableVendors = overviews.filter(
    (v) => v.pendingLineCount > 0 || v.paidLineCount > 0 || v.latestRequest !== null
  );

  if (billableVendors.length === 0) {
    throw new BillingRequestError(
      "BUNDLE_INCOMPLETE",
      `${params.yearMonth}에 묶음 PDF를 생성할 청구 대상 업체가 없습니다.`,
      409
    );
  }

  const STATUS_KO: Record<LiveVendorBillingStatus, string> = {
    IN_REVIEW: "대조 중",
    READY: "요청 가능",
    REQUESTED: "요청함",
    CHANGED_AFTER_REQUEST: "요청 후 변경",
    INVOICE_VERIFIED: "계산서 확인됨",
  };
  const incompleteVendors = billableVendors.filter((v) => v.status !== "INVOICE_VERIFIED");
  const isPreview = Boolean(params.preview);

  if (!isPreview && incompleteVendors.length > 0) {
    throw new BillingRequestError(
      "BUNDLE_INCOMPLETE",
      `모든 업체가 '계산서 확인됨' 상태여야 최종 증빙 묶음 PDF를 생성할 수 있습니다 (미완료 ${incompleteVendors.length}곳: ${incompleteVendors.map((v) => `${v.vendorName}(${STATUS_KO[v.status]})`).join(", ")}).`,
      409
    );
  }

  const allEvidences = await prisma.closingEvidence.findMany({
    where: {
      yearMonth: params.yearMonth,
      vendorId: { in: billableVendors.map((v) => v.vendorId) },
    },
    orderBy: [{ sortOrder: "asc" }, { uploadedAt: "asc" }],
  });

  const docs: BundleInputDoc[] = [];

  for (const v of billableVendors) {
    const vendorEvs = allEvidences.filter((e) => e.vendorId === v.vendorId);
    const supporting = vendorEvs.filter((e) => e.kind !== "TAX_INVOICE");
    const verifiedEvidenceIds = new Set(
      (v.latestRequest?.invoices ?? []).map((inv) => inv.evidenceId)
    );
    const taxInvoices = vendorEvs.filter(
      (e) =>
        e.kind === "TAX_INVOICE" &&
        (verifiedEvidenceIds.size === 0 || verifiedEvidenceIds.has(e.id))
    );

    // 조각 4 #5: 업체별로 증빙 다음에 계산서 순서
    for (const ev of [...supporting, ...taxInvoices]) {
      const loaded = await readClosingEvidenceBytes(ev.id);
      docs.push({
        vendorId: v.vendorId,
        vendorName: v.vendorName,
        kind: ev.kind,
        fileName: ev.originalFileName,
        mimeType: ev.mimeType,
        bytes: loaded.bytes,
      });
    }
  }

  const incompleteReason =
    incompleteVendors.length > 0
      ? `Unverified/Omitted vendors (${incompleteVendors.length}): ${incompleteVendors.map((v) => `${v.vendorId}[${v.status}]`).join(", ")}`
      : null;

  return mergeEvidenceBundlePdfs({
    yearMonth: params.yearMonth,
    preview: isPreview && incompleteVendors.length > 0,
    incompleteReason,
    documents: docs,
  });
}
