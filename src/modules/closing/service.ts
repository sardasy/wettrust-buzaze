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

export async function createOrGetClosingPeriod(yearMonth: string, title?: string) {
  const [y, m] = yearMonth.split("-");
  const defaultTitle = `${y}년 ${Number(m)}월 매입 마감`;
  return prisma.closingPeriod.upsert({
    where: { yearMonth },
    update: {},
    create: {
      yearMonth,
      title: title || defaultTitle,
      status: "DRAFT",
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

export async function ingestEcountPurchaseReport(params: {
  periodId: string;
  fileName: string;
  buffer: Buffer | Uint8Array;
  asOf?: Date;
}) {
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
  const parsed = await parseHometaxPurchaseExcel({
    buffer: params.buffer,
    asOf: params.asOf,
  });

  const vendors = await listVendors();
  const matcher = createVendorMatcher(vendors);

  await prisma.$transaction(async (tx) => {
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
  const period = await prisma.closingPeriod.findUnique({
    where: { id: params.periodId },
    select: { yearMonth: true },
  });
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
    throw new Error(`마감 회차를 찾을 수 없습니다: ${periodId}`);
  }

  const summary = reconcileThreeWay({
    vendors,
    internalLines: period.internalLines.map((l) => ({
      vendorId: l.vendorId,
      vendorNameRaw: l.vendorNameRaw,
      businessRegNoRaw: l.businessRegNoRaw,
      supplyAmount: l.supplyAmount,
      vatAmount: l.vatAmount,
      totalAmount: l.totalAmount,
      taxType: l.taxType,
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

export async function exportPeriodDraftExcel(periodId: string): Promise<{
  fileName: string;
  buffer: Buffer;
}> {
  const period = await getClosingPeriodDetail(periodId);
  if (!period) {
    throw new Error(`마감 회차를 찾을 수 없습니다: ${periodId}`);
  }

  const summary = await runPeriodReconciliation(periodId);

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
    throw new Error(`마감 회차를 찾을 수 없습니다: ${params.periodId}`);
  }
  if (period.reconciliationResults.length === 0) {
    throw new Error("먼저 '업체별 대사 실행'을 완료한 뒤 ERP 기안자료를 생성하세요.");
  }
  const blockingErrors = period.exceptions.filter((e) => e.severity === "ERROR");
  if (blockingErrors.length > 0) {
    throw new Error(
      `대사 오류(ERROR) ${blockingErrors.length}건이 남아 있어 ERP 기안자료를 생성할 수 없습니다. 예외·알림 탭에서 먼저 해소해 주세요.`
    );
  }

  const items = await listItems();
  const itemById = new Map(items.map((i) => [i.id, i]));

  const draft = buildErpDraftDocument({
    yearMonth: period.yearMonth,
    reconciliationMode: period._count.ecountLines === 0 ? "TWO_WAY" : "THREE_WAY",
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
