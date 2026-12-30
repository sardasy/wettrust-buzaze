import { prisma } from "@/lib/prisma";
import { createEcountProvider } from "@/modules/ecount-adapter";
import { parseHometaxPurchaseExcel } from "@/modules/hometax";
import {
  createItemMatcher,
  createVendorMatcher,
  getCompanyProfile,
  listItems,
  listVendors,
} from "@/modules/master";
import { getMonthlyConfirmedAllocationTotals } from "@/modules/allocation/readonly";
import { getMonthlyBillingRequestProjection } from "@/modules/billing-request/readonly";
import { getMonthlyConfirmedVendorTotals } from "@/modules/procurement/readonly";
import { buildDraftClosingWorkbook } from "./draft-excel";
import {
  buildErpDraftDocument,
  renderErpDraftHtml,
  type VendorPaymentOverride,
} from "./erp-draft";
import { parseInternalPurchaseExcel } from "./internal-parser";
import { reconcileThreeWay } from "./reconcile";
import type { DraftListLine, ExclusionLogInput, ReconciliationSummary } from "./types";

export async function listClosingPeriods() {
  return prisma.closingPeriod.findMany({
    orderBy: { yearMonth: "desc" },
    include: {
      _count: {
        select: {
          internalLines: true,
          ecountLines: true,
          hometaxInvoices: true,
          reconciliationResults: true,
          exceptions: true,
        },
      },
    },
  });
}

export async function createOrGetClosingPeriod(
  yearMonth: string,
  title?: string,
  reconcileMode: "TWO_WAY" | "THREE_WAY" = "TWO_WAY"
) {
  const [y, m] = yearMonth.split("-");
  const defaultTitle = `${y}년 ${Number(m)}월 매입 마감`;
  return prisma.closingPeriod.upsert({
    where: { yearMonth },
    update: {},
    create: {
      yearMonth,
      title: title || defaultTitle,
      status: "DRAFT",
      reconcileMode,
    },
  });
}

export async function getClosingPeriodDetail(periodId: string) {
  return prisma.closingPeriod.findUnique({
    where: { id: periodId },
    include: {
      internalLines: {
        include: { vendor: true },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      },
      ecountLines: {
        include: { vendor: true },
        orderBy: { id: "asc" },
      },
      hometaxInvoices: {
        include: { vendor: true },
        orderBy: { id: "asc" },
      },
      reconciliationResults: {
        include: { exceptions: true },
        orderBy: { vendorName: "asc" },
      },
      exceptions: {
        orderBy: [{ severity: "asc" }, { vendorName: "asc" }],
      },
      exclusionLogs: {
        orderBy: [{ createdAt: "desc" }, { vendorName: "asc" }],
      },
    },
  });
}

export async function recordExclusionLogs(
  periodId: string,
  logs: ExclusionLogInput[],
  replaceSourceType?: string
) {
  await prisma.$transaction(async (tx) => {
    if (replaceSourceType) {
      await tx.purchaseExclusionLog.deleteMany({
        where: { periodId, sourceType: replaceSourceType },
      });
    }
    if (logs.length > 0) {
      await tx.purchaseExclusionLog.createMany({
        data: logs.map((l) => ({
          periodId,
          sourceType: l.sourceType,
          vendorName: l.vendorName,
          itemName: l.itemName,
          quantity: l.quantity,
          supplyAmount: l.supplyAmount,
          reasonCode: l.reasonCode,
          reasonText: l.reasonText,
          evidenceNote: l.evidenceNote ?? null,
          sourceRef: l.sourceRef ?? null,
        })),
      });
    }
  });
}

export class ClosingPeriodNotFoundError extends Error {
  readonly code = "NOT_FOUND" as const;
  readonly status = 404 as const;
  constructor(periodId: string) {
    super(`마감 회차를 찾을 수 없습니다: ${periodId}`);
    this.name = "ClosingPeriodNotFoundError";
  }
}

export class ClosingPeriodLockedError extends Error {
  readonly code = "PERIOD_LOCKED" as const;
  readonly status = 409 as const;
  constructor(yearMonth: string, status: string) {
    super(`확정 잠금된 마감 회차(${yearMonth}, 상태: ${status})는 원본 재업로드·재대사할 수 없습니다.`);
    this.name = "ClosingPeriodLockedError";
  }
}

export class ClosingNotReconciledError extends Error {
  readonly code = "NOT_RECONCILED" as const;
  readonly status = 409 as const;
  constructor(yearMonth: string) {
    super(`마감 회차(${yearMonth})는 아직 대사가 실행되지 않았습니다. 먼저 대사를 실행한 뒤 기안 자료를 생성하세요.`);
    this.name = "ClosingNotReconciledError";
  }
}

export class ClosingConfirmBlockedError extends Error {
  readonly code = "BLOCKING_EXCEPTIONS_EXIST" as const;
  readonly status = 409 as const;
  constructor(public readonly blockingCount: number, details: string[]) {
    super(
      `차단 등급(ERROR) 예외 ${blockingCount}건이 남아 있어 마감 확정할 수 없습니다: ${details.slice(0, 3).join(" / ")}`
    );
    this.name = "ClosingConfirmBlockedError";
  }
}

async function assertPeriodNotLocked(
  periodId: string,
  db: Pick<typeof prisma, "closingPeriod"> = prisma
) {
  const period = await db.closingPeriod.findUnique({
    where: { id: periodId },
    select: { yearMonth: true, status: true, reconcileMode: true },
  });
  if (!period) {
    throw new ClosingPeriodNotFoundError(periodId);
  }
  if (period.status === "APPROVED" || period.status === "CLOSED") {
    throw new ClosingPeriodLockedError(period.yearMonth, period.status);
  }
  return period;
}

export async function updateClosingPeriodMode(
  periodId: string,
  reconcileMode: "TWO_WAY" | "THREE_WAY"
) {
  return prisma.$transaction(async (tx) => {
    await assertPeriodNotLocked(periodId, tx);
    return tx.closingPeriod.update({
      where: { id: periodId },
      data: {
        reconcileMode,
        status: "DRAFT",
        reconciledAt: null,
      },
    });
  });
}

export async function clearEcountPurchaseLines(periodId: string) {
  return prisma.$transaction(async (tx) => {
    const period = await assertPeriodNotLocked(periodId, tx);
    const deleted = await tx.ecountPurchaseLine.deleteMany({
      where: { periodId },
    });
    const updated = await tx.closingPeriod.update({
      where: { id: periodId },
      data: {
        ecountAsOf: null,
        ecountFileName: null,
        ecountTemplateVersion: null,
        ...(period.reconcileMode === "THREE_WAY"
          ? { status: "DRAFT" as const, reconciledAt: null }
          : {}),
      },
    });
    return { deletedCount: deleted.count, period: updated };
  });
}

export async function ingestEcountPurchaseReport(params: {
  periodId: string;
  fileName: string;
  buffer: Buffer | Uint8Array;
  asOf?: Date;
}) {
  await assertPeriodNotLocked(params.periodId);
  const provider = createEcountProvider();
  const parsed = await provider.readMonthlyPurchaseReport({
    buffer: params.buffer,
    asOf: params.asOf,
  });

  const [vendors, items] = await Promise.all([listVendors(), listItems()]);
  const matcher = createVendorMatcher(vendors);
  const itemMatcher = createItemMatcher(
    items.map((it) => ({ ...it, vendorName: it.vendor?.name ?? null }))
  );

  await prisma.$transaction(async (tx) => {
    await assertPeriodNotLocked(params.periodId, tx);
    await tx.ecountPurchaseLine.deleteMany({
      where: { periodId: params.periodId },
    });

    if (parsed.rows.length > 0) {
      await tx.ecountPurchaseLine.createMany({
        data: parsed.rows.map((r) => {
          const matched = matcher.match({
            businessRegNo: r.businessRegNo,
            vendorName: r.vendorName,
          });
          const matchedItem = itemMatcher.match({
            vendorId: matched?.id ?? null,
            vendorName: matched?.name ?? r.vendorName,
            rawItemName: r.itemName,
            itemCode: r.ecountItemCode,
          });
          return {
            periodId: params.periodId,
            vendorId: matched?.id ?? null,
            purchaseDate: r.purchaseDate,
            vendorNameRaw: r.vendorName,
            businessRegNoRaw: r.businessRegNo,
            ecountItemCode: r.ecountItemCode,
            itemId: matchedItem?.id ?? null,
            standardItemName: matchedItem?.name ?? null,
            itemName: r.itemName,
            spec: r.spec,
            quantity: r.quantity,
            unitPrice: r.unitPrice,
            supplyAmount: r.supplyAmount,
            vatAmount: r.vatAmount,
            totalAmount: r.totalAmount,
            paymentType:
              r.quantity > 0 && r.unitPrice === 0 && r.supplyAmount === 0n
                ? "FREE"
                : "PAID",
            remark: r.remark,
          };
        }),
      });
    }

    await tx.closingPeriod.update({
      where: { id: params.periodId },
      data: {
        ecountAsOf: parsed.asOf,
        ecountFileName: params.fileName,
        ecountTemplateVersion: parsed.templateVersion,
        status: "DRAFT",
        reconciledAt: null,
      },
    });
  });

  return {
    rowCount: parsed.rows.length,
    templateVersion: parsed.templateVersion,
    asOf: parsed.asOf,
    warnings: parsed.warnings,
  };
}

export async function ingestHometaxPurchaseExcel(params: {
  periodId: string;
  fileName: string;
  buffer: Buffer | Uint8Array;
  asOf?: Date;
}) {
  await assertPeriodNotLocked(params.periodId);
  const parsed = await parseHometaxPurchaseExcel({
    buffer: params.buffer,
    asOf: params.asOf,
  });

  const vendors = await listVendors();
  const matcher = createVendorMatcher(vendors);

  await prisma.$transaction(async (tx) => {
    await assertPeriodNotLocked(params.periodId, tx);
    await tx.hometaxInvoice.deleteMany({
      where: { periodId: params.periodId },
    });

    if (parsed.rows.length > 0) {
      await tx.hometaxInvoice.createMany({
        data: parsed.rows.map((r) => {
          const matched = matcher.match({
            businessRegNo: r.supplierBizNo,
            vendorName: r.supplierName,
          });
          return {
            periodId: params.periodId,
            vendorId: matched?.id ?? null,
            approvalNo: r.approvalNo,
            officialApprovalNo: r.officialApprovalNo,
            issueDate: r.issueDate,
            supplierBizNo: r.supplierBizNo,
            supplierName: r.supplierName,
            buyerBizNo: r.buyerBizNo,
            buyerAddress: r.buyerAddress,
            itemName: r.itemName,
            supplyAmount: r.supplyAmount,
            vatAmount: r.vatAmount,
            totalAmount: r.totalAmount,
            taxType: r.taxType,
          };
        }),
      });
    }

    await tx.closingPeriod.update({
      where: { id: params.periodId },
      data: {
        hometaxAsOf: parsed.asOf,
        hometaxFileName: params.fileName,
        status: "DRAFT",
        reconciledAt: null,
      },
    });
  });

  return {
    rowCount: parsed.rows.length,
    asOf: parsed.asOf,
    warnings: parsed.warnings,
  };
}

export async function ingestInternalPurchaseExcel(params: {
  periodId: string;
  fileName: string;
  buffer: Buffer | Uint8Array;
  sheetName?: string;
}) {
  const period = await assertPeriodNotLocked(params.periodId);
  const parsed = await parseInternalPurchaseExcel({
    buffer: params.buffer,
    yearMonth: period?.yearMonth,
    sheetName: params.sheetName,
    fileName: params.fileName,
  });

  const [vendors, items] = await Promise.all([listVendors(), listItems()]);
  const matcher = createVendorMatcher(vendors);
  const itemMatcher = createItemMatcher(
    items.map((it) => ({ ...it, vendorName: it.vendor?.name ?? null }))
  );

  let unmappedCount = 0;

  await prisma.$transaction(async (tx) => {
    await assertPeriodNotLocked(params.periodId, tx);
    await tx.internalPurchaseLine.deleteMany({
      where: { periodId: params.periodId },
    });

    if (parsed.rows.length > 0) {
      await tx.internalPurchaseLine.createMany({
        data: parsed.rows.map((r, idx) => {
          const matched = matcher.match({
            businessRegNo: r.businessRegNoRaw,
            vendorName: r.vendorNameRaw,
          });
          const matchedItem = itemMatcher.match({
            vendorId: matched?.id ?? null,
            vendorName: matched?.name ?? r.vendorNameRaw,
            rawItemName: r.itemName,
          });
          if (!matchedItem) unmappedCount += 1;
          return {
            periodId: params.periodId,
            vendorId: matched?.id ?? null,
            vendorNameRaw: r.vendorNameRaw,
            businessRegNoRaw: r.businessRegNoRaw,
            category: r.category,
            itemId: matchedItem?.id ?? null,
            standardItemName: matchedItem?.name ?? null,
            itemName: r.itemName,
            spec: r.spec,
            quantity: r.quantity,
            unitPrice: r.unitPrice,
            supplyAmount: r.supplyAmount,
            vatAmount: r.vatAmount,
            totalAmount: r.totalAmount,
            taxType: r.taxType,
            paymentType: r.paymentType,
            paymentTypeExplicit: r.paymentTypeExplicit,
            note: r.note,
            sortOrder: idx + 1,
          };
        }),
      });
    }

    // Automatically log FREE items excluded from draft closing list
    await tx.purchaseExclusionLog.deleteMany({
      where: { periodId: params.periodId, reasonCode: "FREE_ITEM_DRAFT_EXCLUDED" },
    });
    const freeRows = parsed.rows.filter((r) => r.paymentType === "FREE");
    if (freeRows.length > 0) {
      await tx.purchaseExclusionLog.createMany({
        data: freeRows.map((r) => ({
          periodId: params.periodId,
          sourceType: "internal",
          vendorName: r.vendorNameRaw,
          itemName: r.itemName,
          quantity: r.quantity,
          supplyAmount: r.supplyAmount,
          reasonCode: "FREE_ITEM_DRAFT_EXCLUDED",
          reasonText: "무상 품목 — 기안용 매입 부자재 리스트 집계 제외",
          evidenceNote: r.note ?? "유·무상 구분 FREE (단가 0원)",
          sourceRef: `${params.fileName}#row${r.rowNumber}`,
        })),
      });
    }

    await tx.closingPeriod.update({
      where: { id: params.periodId },
      data: {
        internalFileName: params.fileName,
        status: "DRAFT",
        reconciledAt: null,
      },
    });
  });

  return {
    rowCount: parsed.rows.length,
    unmappedCount,
    sheetName: parsed.sheetName,
  };
}

export async function runPeriodReconciliation(
  periodId: string
): Promise<ReconciliationSummary> {
  const [vendors, companyProfile, period] = await Promise.all([
    listVendors(),
    getCompanyProfile(),
    prisma.closingPeriod.findUnique({
      where: { id: periodId },
      include: {
        internalLines: true,
        ecountLines: true,
        hometaxInvoices: true,
      },
    }),
  ]);

  if (!period) {
    throw new ClosingPeriodNotFoundError(periodId);
  }
  if (period.status === "APPROVED" || period.status === "CLOSED") {
    throw new ClosingPeriodLockedError(period.yearMonth, period.status);
  }

  const billingRequests = await getMonthlyBillingRequestProjection(period.yearMonth);

  const summary = reconcileThreeWay({
    vendors,
    mode: period.reconcileMode,
    billingRequests,
    internalLines: period.internalLines.map((l) => ({
      vendorId: l.vendorId,
      vendorNameRaw: l.vendorNameRaw,
      businessRegNoRaw: l.businessRegNoRaw,
      supplyAmount: l.supplyAmount,
      vatAmount: l.vatAmount,
      totalAmount: l.totalAmount,
      taxType: l.taxType,
      quantity: Number(l.quantity),
      unitPrice: Number(l.unitPrice),
      paymentType: l.paymentType,
      paymentTypeExplicit: l.paymentTypeExplicit,
      note: l.note,
      itemName: l.itemName,
    })),
    ecountLines: period.ecountLines.map((l) => ({
      vendorId: l.vendorId,
      vendorNameRaw: l.vendorNameRaw,
      businessRegNoRaw: l.businessRegNoRaw,
      supplyAmount: l.supplyAmount,
      vatAmount: l.vatAmount,
      totalAmount: l.totalAmount,
    })),
    hometaxInvoices: period.hometaxInvoices.map((inv) => ({
      vendorId: inv.vendorId,
      vendorNameRaw: inv.supplierName,
      businessRegNoRaw: inv.supplierBizNo,
      supplyAmount: inv.supplyAmount,
      vatAmount: inv.vatAmount,
      totalAmount: inv.totalAmount,
      taxType: inv.taxType,
      approvalNo: inv.officialApprovalNo ?? inv.approvalNo,
      issueDate: inv.issueDate,
      buyerAddress: inv.buyerAddress,
    })),
    targetYearMonth: period.yearMonth,
    companyProfile,
  });

  await prisma.$transaction(async (tx) => {
    await tx.reconciliationException.deleteMany({ where: { periodId } });
    await tx.reconciliationResult.deleteMany({ where: { periodId } });

    for (const v of summary.vendors) {
      const created = await tx.reconciliationResult.create({
        data: {
          periodId,
          vendorId: v.vendorId,
          vendorKey: v.vendorKey,
          vendorName: v.vendorName,
          businessRegNo: v.businessRegNo,
          taxType: v.taxType,
          internalSupply: v.internalSupply,
          internalVat: v.internalVat,
          internalTotal: v.internalTotal,
          ecountSupply: v.ecountSupply,
          ecountVat: v.ecountVat,
          ecountTotal: v.ecountTotal,
          hometaxSupply: v.hometaxSupply,
          hometaxVat: v.hometaxVat,
          hometaxTotal: v.hometaxTotal,
          diffEcountVsHometax: v.diffEcountVsHometax,
          diffInternalVsEcount: v.diffInternalVsEcount,
          diffInternalVsHometax: v.diffInternalVsHometax,
          status: v.status,
        },
      });

      if (v.exceptions.length > 0) {
        await tx.reconciliationException.createMany({
          data: v.exceptions.map((e) => ({
            periodId,
            resultId: created.id,
            vendorName: e.vendorName,
            businessRegNo: e.businessRegNo,
            code: e.code,
            severity: e.severity,
            message: e.message,
            amountDiff: e.amountDiff,
          })),
        });
      }
    }

    await tx.closingPeriod.update({
      where: { id: periodId },
      data: {
        status: "RECONCILED",
        reconciledAt: new Date(),
      },
    });
  });

  return summary;
}

/**
 * T14 · T19: 마감 회차 확정 및 잠금.
 * - 차단 등급(ERROR) 예외가 1건이라도 존재하면(예: 중복 승인번호·타월 혼입·금액 불일치) 합계가 맞아도 확정을 차단한다.
 * - 확정(CLOSED) 이후에는 원본 재업로드·재대사가 409 PERIOD_LOCKED로 차단된다.
 */
export async function confirmClosingPeriod(periodId: string, confirmedBy: string) {
  return prisma.$transaction(async (tx) => {
    const period = await tx.closingPeriod.findUnique({
      where: { id: periodId },
      include: {
        exceptions: true,
        reconciliationResults: true,
      },
    });
    if (!period) {
      throw new ClosingPeriodNotFoundError(periodId);
    }
    if (period.status === "CLOSED" || period.status === "APPROVED") {
      return { alreadyClosed: true, confirmedBy: period.confirmedBy ?? confirmedBy, period };
    }
    if (period.status !== "RECONCILED") {
      throw new ClosingNotReconciledError(period.yearMonth);
    }

    const blocking = period.exceptions.filter(
      (e) => e.severity === "ERROR" || e.code === "BEFORE_BILLING_REQUEST"
    );
    if (blocking.length > 0) {
      throw new ClosingConfirmBlockedError(
        blocking.length,
        blocking.map((b) => `${b.vendorName}: ${b.message}`)
      );
    }

    // Q04: 대사(RECONCILED) 이후라도 발행 요청 기준 배분·명세 금액이 1원이라도 변경됐으면 기존 회차 확정 차단
    const liveBillingRequests = await getMonthlyBillingRequestProjection(period.yearMonth);
    const driftedAfterRequest = liveBillingRequests.filter(
      (r) => r.status === "CHANGED_AFTER_REQUEST" || r.status === "UNREQUESTED"
    );
    if (driftedAfterRequest.length > 0) {
      throw new ClosingConfirmBlockedError(
        driftedAfterRequest.length,
        driftedAfterRequest.map((r) =>
          r.status === "CHANGED_AFTER_REQUEST"
            ? `${r.vendorNameRaw}: 발행 요청 이후 배분·명세 금액이 변경되어 기존 회차로 확정할 수 없습니다.`
            : `${r.vendorNameRaw}: 아직 세금계산서 발행 요청이 완료되지 않았습니다.`
        )
      );
    }

    // 항목 1: 상태가 RECONCILED일 때만 CLOSED로 전이하는 조건부 갱신
    const updatedCount = await tx.closingPeriod.updateMany({
      where: { id: periodId, status: "RECONCILED" },
      data: {
        status: "CLOSED",
        confirmedBy,
        confirmedAt: new Date(),
      },
    });
    if (updatedCount.count === 0) {
      throw new Error("회차 상태가 변경되어 확정할 수 없습니다. 다시 대사를 실행한 뒤 확정하세요.");
    }

    const updated = await tx.closingPeriod.findUniqueOrThrow({ where: { id: periodId } });
    return { alreadyClosed: false, confirmedBy, period: updated };
  });
}

function buildSummaryFromSavedPeriod(
  period: NonNullable<Awaited<ReturnType<typeof getClosingPeriodDetail>>>
): ReconciliationSummary {
  const mode = period.reconcileMode ?? "TWO_WAY";
  const vendors = period.reconciliationResults.map((r) => ({
    vendorId: r.vendorId,
    vendorKey: r.vendorKey,
    vendorName: r.vendorName,
    businessRegNo: r.businessRegNo,
    taxType: r.taxType,
    internalCount: 0,
    internalSupply: r.internalSupply,
    internalVat: r.internalVat,
    internalTotal: r.internalTotal,
    ecountCount: 0,
    ecountSupply: r.ecountSupply,
    ecountVat: r.ecountVat,
    ecountTotal: r.ecountTotal,
    hometaxCount: 0,
    hometaxSupply: r.hometaxSupply,
    hometaxVat: r.hometaxVat,
    hometaxTotal: r.hometaxTotal,
    diffEcountVsHometax: r.diffEcountVsHometax,
    diffInternalVsEcount: r.diffInternalVsEcount,
    diffInternalVsHometax: r.diffInternalVsHometax,
    status: r.status,
    exceptions: r.exceptions.map((e) => ({
      vendorKey: r.vendorKey,
      vendorName: e.vendorName,
      businessRegNo: e.businessRegNo,
      code: e.code,
      severity: e.severity,
      message: e.message,
      amountDiff: e.amountDiff,
    })),
  }));

  const exceptions = period.exceptions.map((e) => ({
    vendorKey: e.businessRegNo ?? e.vendorName,
    vendorName: e.vendorName,
    businessRegNo: e.businessRegNo,
    code: e.code,
    severity: e.severity,
    message: e.message,
    amountDiff: e.amountDiff,
  }));

  let internalSupplyTotal = 0n;
  let internalVatTotal = 0n;
  let internalGrandTotal = 0n;
  let ecountSupplyTotal = 0n;
  let ecountVatTotal = 0n;
  let ecountGrandTotal = 0n;
  let hometaxSupplyTotal = 0n;
  let hometaxVatTotal = 0n;
  let hometaxGrandTotal = 0n;
  for (const v of vendors) {
    internalSupplyTotal += v.internalSupply;
    internalVatTotal += v.internalVat;
    internalGrandTotal += v.internalTotal;
    ecountSupplyTotal += v.ecountSupply;
    ecountVatTotal += v.ecountVat;
    ecountGrandTotal += v.ecountTotal;
    hometaxSupplyTotal += v.hometaxSupply;
    hometaxVatTotal += v.hometaxVat;
    hometaxGrandTotal += v.hometaxTotal;
  }

  const matchedCount = vendors.filter((v) => v.status === "MATCHED").length;
  const unverifiedFreePriceCount = exceptions.filter((e) =>
    e.message.includes("단가 미확인·무상 근거 누락")
  ).length;

  return {
    mode,
    vendorCount: vendors.length,
    matchedCount,
    exceptionVendorCount: vendors.length - matchedCount,
    totalExceptions: exceptions.length,
    internalSupplyTotal,
    internalVatTotal,
    internalGrandTotal,
    ecountSupplyTotal,
    ecountVatTotal,
    ecountGrandTotal,
    hometaxSupplyTotal,
    hometaxVatTotal,
    hometaxGrandTotal,
    vendors,
    exceptions,
    unverifiedFreePriceCount,
    r10ReceiptVerificationStatus: "NOT_VERIFIED_PHASE1",
    r10Notice: "1차 마감 범위: 발주·입고(R10) 미검증",
  };
}

export async function exportPeriodDraftExcel(periodId: string): Promise<{
  fileName: string;
  buffer: Buffer;
}> {
  const period = await getClosingPeriodDetail(periodId);
  if (!period) {
    throw new ClosingPeriodNotFoundError(periodId);
  }

  // Q10 (SRC-CLS-008): 대사 전(DRAFT) 다운로드 거절 및 GET 요청 시 상태·결과 불변 보장
  if (period.status === "DRAFT") {
    throw new ClosingNotReconciledError(period.yearMonth);
  }

  const summary = buildSummaryFromSavedPeriod(period);

  const draftLines: DraftListLine[] =
    period.internalLines.length > 0
      ? period.internalLines.map((l) => ({
          vendorName: l.vendor?.name ?? l.vendorNameRaw,
          category: l.category,
          itemName: l.itemName,
          spec: l.spec,
          quantity: Number(l.quantity),
          unitPrice: Number(l.unitPrice),
          supplyAmount: l.supplyAmount,
          vatAmount: l.vatAmount,
          totalAmount: l.totalAmount,
          taxType: l.taxType,
          paymentType: l.paymentType,
          note: l.note ?? "",
        }))
      : period.ecountLines.map((l) => ({
          vendorName: l.vendor?.name ?? l.vendorNameRaw,
          category: "부자재",
          itemName: l.itemName,
          spec: l.spec ?? "ea",
          quantity: Number(l.quantity),
          unitPrice: Number(l.unitPrice),
          supplyAmount: l.supplyAmount,
          vatAmount: l.vatAmount,
          totalAmount: l.totalAmount,
          taxType: l.supplyAmount > 0n && l.vatAmount === 0n ? "ZERO_RATED" : "TAXABLE",
          paymentType: l.paymentType,
          note: l.remark ?? "",
        }));

  const buffer = await buildDraftClosingWorkbook({
    yearMonth: period.yearMonth,
    ecountAsOf: period.ecountAsOf,
    hometaxAsOf: period.hometaxAsOf,
    lines: draftLines,
    reconciliation: summary,
  });

  return {
    fileName: `${period.yearMonth}_기안용_매입부자재리스트.xlsx`,
    buffer,
  };
}

/**
 * Cross-checks Slice 2 (발주→입고→마감확인서) vendor totals against Slice 1 reconciliation
 * using strictly read-only procurement projection.
 */
export async function comparePeriodWithProcurement(periodId: string) {
  const period = await prisma.closingPeriod.findUnique({
    where: { id: periodId },
    include: { reconciliationResults: true },
  });
  if (!period) {
    throw new Error(`마감 회차를 찾을 수 없습니다: ${periodId}`);
  }

  const procurementTotals = await getMonthlyConfirmedVendorTotals(period.yearMonth);
  const procByVendorName = new Map(
    procurementTotals.map((p) => [p.vendorName, p])
  );

  const comparisons = period.reconciliationResults.map((r) => {
    const p = procByVendorName.get(r.vendorName);
    const procurementTotal = p?.totalAmount ?? 0n;
    const diff = procurementTotal - r.hometaxTotal;
    return {
      vendorName: r.vendorName,
      slice1Total: r.hometaxTotal,
      procurementTotal,
      diff,
      matched: diff === 0n,
      activeConfirmationNo: p?.activeConfirmationNo ?? null,
    };
  });

  const allMatched =
    comparisons.length > 0 && comparisons.every((c) => c.matched);
  const grandTotal = comparisons.reduce((s, c) => s + c.procurementTotal, 0n);

  return {
    yearMonth: period.yearMonth,
    vendorCount: comparisons.length,
    allMatched,
    grandTotal,
    comparisons,
  };
}

/**
 * ADR-001: Cross-checks confirmed allocations (AUTO | CONFIRMED) from Allocation Ledger
 * against Slice 1 reconciliation totals via strictly read-only allocation/readonly.ts.
 */
export async function comparePeriodWithAllocations(periodId: string) {
  const period = await prisma.closingPeriod.findUnique({
    where: { id: periodId },
    include: { reconciliationResults: true },
  });
  if (!period) {
    throw new Error(`마감 회차를 찾을 수 없습니다: ${periodId}`);
  }

  const confirmedTotals = await getMonthlyConfirmedAllocationTotals(period.yearMonth);
  const allocByVendorName = new Map(
    confirmedTotals.map((a) => [a.vendorName, a])
  );

  const comparisons = period.reconciliationResults.map((r) => {
    const a = allocByVendorName.get(r.vendorName);
    const allocationTotal = a?.totalAmount ?? 0n;
    const diff = allocationTotal - r.hometaxTotal;
    return {
      vendorName: r.vendorName,
      slice1Total: r.hometaxTotal,
      allocationTotal,
      diff,
      matched: diff === 0n,
      confirmedAllocationCount: a?.confirmedAllocationCount ?? 0,
    };
  });

  const allMatched =
    comparisons.length > 0 && comparisons.every((c) => c.matched);
  const grandTotal = comparisons.reduce((s, c) => s + c.allocationTotal, 0n);

  return {
    yearMonth: period.yearMonth,
    vendorCount: comparisons.length,
    allMatched,
    grandTotal,
    comparisons,
  };
}

/**
 * Generates ECOUNT 전자결재 공통서식(`부자재 월마감 구매품의`) payload + paste/print HTML
 * directly from the period's 3-way reconciliation results.
 * Never auto-copies prior approver names, signatures, comments, or raw bank account numbers.
 */
export async function generatePeriodErpDraft(params: {
  periodId: string;
  prevDraftRef?: string;
  defaultPaymentDate?: string;
  paymentOverrides?: VendorPaymentOverride[];
}) {
  const period = await prisma.closingPeriod.findUnique({
    where: { id: params.periodId },
    include: {
      internalLines: {
        include: { vendor: true },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      },
      _count: {
        select: { ecountLines: true },
      },
      reconciliationResults: {
        include: { vendor: true },
        orderBy: { vendorName: "asc" },
      },
      exceptions: {
        orderBy: [{ severity: "asc" }, { vendorName: "asc" }],
      },
      exclusionLogs: {
        orderBy: { vendorName: "asc" },
      },
    },
  });
  if (!period) {
    throw new ClosingPeriodNotFoundError(params.periodId);
  }
  if (period.status === "DRAFT" || period.reconciliationResults.length === 0) {
    throw new ClosingNotReconciledError(period.yearMonth);
  }
  const blockingErrors = period.exceptions.filter(
    (e) => e.severity === "ERROR" || e.code === "BEFORE_BILLING_REQUEST"
  );
  if (blockingErrors.length > 0) {
    throw new ClosingConfirmBlockedError(
      blockingErrors.length,
      blockingErrors.map((b) => `${b.vendorName}: ${b.message}`)
    );
  }

  const items = await listItems();
  const itemById = new Map(items.map((i) => [i.id, i]));

  const draft = buildErpDraftDocument({
    yearMonth: period.yearMonth,
    reconciliationMode: period.reconcileMode ?? "TWO_WAY",
    prevDraftRef: params.prevDraftRef,
    defaultPaymentDate: params.defaultPaymentDate,
    paymentOverrides: params.paymentOverrides,
    lines: period.internalLines.map((l) => {
      const masterItem = l.itemId ? itemById.get(l.itemId) : null;
      return {
        vendorId: l.vendorId,
        vendorName: l.vendor?.name ?? l.vendorNameRaw,
        category: l.category,
        itemName: l.standardItemName ?? l.itemName,
        spec: l.spec,
        quantity: Number(l.quantity),
        unitPrice: Number(l.unitPrice),
        defaultUnitPrice:
          masterItem?.defaultUnitPrice != null
            ? Number(masterItem.defaultUnitPrice)
            : null,
        supplyAmount: l.supplyAmount,
        vatAmount: l.vatAmount,
        totalAmount: l.totalAmount,
        taxType: l.taxType,
        paymentType: l.paymentType,
        note: l.note,
      };
    }),
    vendorResults: period.reconciliationResults.map((r) => ({
      vendorId: r.vendorId,
      vendorName: r.vendorName,
      businessRegNo: r.businessRegNo,
      bankName: r.vendor?.bankName ?? null,
      taxType: r.taxType,
      supplyAmount: r.hometaxSupply > 0n ? r.hometaxSupply : r.internalSupply,
      vatAmount: r.hometaxSupply > 0n ? r.hometaxVat : r.internalVat,
      totalAmount: r.hometaxTotal > 0n ? r.hometaxTotal : r.internalTotal,
    })),
    exceptions: period.exceptions.map((e) => ({
      vendorName: e.vendorName,
      code: e.code,
      severity: e.severity,
      message: e.message,
    })),
    exclusions: period.exclusionLogs.map((x) => ({
      vendorName: x.vendorName,
      itemName: x.itemName,
      reasonCode: x.reasonCode,
      reasonText: x.reasonText,
    })),
  });

  const html = renderErpDraftHtml(draft);
  return { draft, html };
}
