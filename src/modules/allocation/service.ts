import { prisma } from "@/lib/prisma";
import {
  computeStatementLineFingerprint,
  listStatementLines,
  normalizeAliasKey,
} from "@/modules/statement";
import { writeClosingTagsToPoExcel } from "./excel-writeback";
import { computePoLineRemainingQty } from "./matcher";
import { runAllocationBatch } from "./policy";
import type {
  AllocatablePoLine,
  AllocatableStatementLine,
  ExcelAllocationReviewRow,
  ExcelTagWritebackItem,
  UnitConversionRule,
  VendorItemAliasEntry,
} from "./types";

export class AllocationPeriodLockedError extends Error {
  readonly code = "PERIOD_LOCKED" as const;
  readonly status = 409 as const;
  constructor(yearMonth: string, status: string) {
    super(`확정 잠금된 마감 회차(${yearMonth}, 상태: ${status})의 배분은 재실행·확정·거절할 수 없습니다.`);
    this.name = "AllocationPeriodLockedError";
  }
}

async function assertAllocationPeriodOpen(
  db: Pick<typeof prisma, "closingPeriod">,
  yearMonth: string
) {
  const period = await db.closingPeriod.findUnique({
    where: { yearMonth },
    select: { status: true },
  });
  if (period && (period.status === "APPROVED" || period.status === "CLOSED")) {
    throw new AllocationPeriodLockedError(yearMonth, period.status);
  }
}

export async function executeMonthlyAllocation(yearMonth: string) {
  await assertAllocationPeriodOpen(prisma, yearMonth);
  const [stmtRows, poOrders, conversions, existingAllocations, aliasRows] =
    await Promise.all([
      listStatementLines(yearMonth),
      prisma.purchaseOrder.findMany({
        where: { status: { not: "CANCELLED" } },
        include: {
          vendor: true,
          lines: {
            include: {
              allocations: {
                where: {
                  yearMonth: { not: yearMonth },
                  status: { in: ["AUTO", "CONFIRMED"] },
                },
              },
            },
            orderBy: { lineCode: "asc" },
          },
        },
        orderBy: [{ orderDate: "asc" }, { poNumber: "asc" }],
      }),
      prisma.itemUnitConversion.findMany({
        include: { vendor: true },
      }),
      prisma.allocation.findMany({
        where: { yearMonth },
      }),
      prisma.vendorItemAlias.findMany(),
    ]);

  if (stmtRows.length === 0) {
    throw new Error(`${yearMonth}월 거래명세서 데이터가 없습니다. 먼저 명세서 엑셀을 업로드해 주세요.`);
  }

  // 조각 1 #7: 명세서 줄별 현재 입력 지문(fingerprint) 계산
  const fingerprintByStmtId = new Map<string, string>();
  for (const s of stmtRows) {
    fingerprintByStmtId.set(
      s.id,
      computeStatementLineFingerprint({
        vendorId: s.vendorId,
        vendorNameRaw: s.vendorNameRaw,
        itemId: s.itemId,
        rawItemName: s.rawItemName,
        unit: s.unit,
        billedQty: Number(s.billedQty),
        billedUnitPrice: Number(s.billedUnitPrice),
        billedSupplyAmount: s.billedSupplyAmount,
        paymentType: s.paymentType,
        unitPriceBlank: s.unitPriceBlank,
        paymentTypeExplicit: s.paymentTypeExplicit,
      })
    );
  }

  // 입력이 바뀌지 않은 CONFIRMED / REJECTED 배분은 보존하고, 그 확정 수량은 발주 잔량에서 차감
  const preservedAllocationIds = new Set<string>();
  const preservedStmtIds = new Set<string>();
  const preservedConfirmedQtyByPoId = new Map<string, number>();

  for (const alloc of existingAllocations) {
    if (alloc.status !== "CONFIRMED" && alloc.status !== "REJECTED") continue;
    const currentFp = fingerprintByStmtId.get(alloc.statementLineId);
    if (!currentFp) continue;
    if (alloc.inputFingerprint && alloc.inputFingerprint !== currentFp) continue;

    preservedAllocationIds.add(alloc.id);
    preservedStmtIds.add(alloc.statementLineId);
    if (alloc.status === "CONFIRMED" && alloc.poLineId) {
      const prev = preservedConfirmedQtyByPoId.get(alloc.poLineId) ?? 0;
      preservedConfirmedQtyByPoId.set(alloc.poLineId, prev + Number(alloc.poUnitQty));
    }
  }

  const poLines: AllocatablePoLine[] = poOrders.flatMap((order) =>
    order.lines.map((line) => ({
      id: line.id,
      poNumber: order.poNumber,
      lineCode: line.lineCode,
      vendorId: order.vendorId,
      vendorName: order.vendor.name,
      orderDate: order.orderDate,
      requestedDeliveryDate: order.requestedDeliveryDate,
      itemId: line.itemId,
      itemName: line.itemName,
      itemCode: null,
      unit: line.unit,
      orderQty: Number(line.orderQty),
      unitPrice: Number(line.unitPrice),
      priorConfirmedPoQty:
        line.allocations.reduce((s, a) => s + Number(a.poUnitQty), 0) +
        (preservedConfirmedQtyByPoId.get(line.id) ?? 0),
      closedShortageQty: Number(line.closedShortageQty),
      sourceClosingTag: line.sourceClosingTag,
      sourceSheetName: line.sourceSheetName,
      sourceRowNumber: line.sourceRowNumber,
    }))
  );

  const statementLinesToEvaluate: AllocatableStatementLine[] = stmtRows
    .filter((s) => !preservedStmtIds.has(s.id))
    .map((s) => ({
      id: s.id,
      yearMonth: s.yearMonth,
      vendorId: s.vendorId ?? s.statement.vendor?.id ?? s.vendorNameRaw,
      vendorName: s.statement.vendor?.name ?? s.vendorNameRaw,
      billingBasis: s.statement.vendor?.billingBasis ?? "DELIVERY",
      itemId: s.itemId,
      itemName: s.standardItemName ?? s.rawItemName,
      rawItemName: s.rawItemName,
      itemCode: s.itemCode,
      unit: s.unit,
      billedQty: Number(s.billedQty),
      billedUnitPrice: Number(s.billedUnitPrice),
      billedSupplyAmount: s.billedSupplyAmount,
      paymentType: s.paymentType,
      unitPriceBlank: s.unitPriceBlank,
      paymentTypeExplicit: s.paymentTypeExplicit,
      taxType: s.taxType,
      note: s.note,
    }));

  const conversionRules: UnitConversionRule[] = conversions.map((c) => ({
    vendorKey: c.vendor?.name ?? null,
    itemId: c.itemId,
    itemKeyword: c.itemKeyword,
    poUnit: c.poUnit,
    statementUnit: c.statementUnit,
    factor: Number(c.factor),
  }));

  const vendorAliases: VendorItemAliasEntry[] = aliasRows.map((a) => ({
    vendorId: a.vendorId,
    statementName: a.statementName,
    poItemName: a.poItemName,
    itemId: a.itemId,
  }));

  const batch = runAllocationBatch({
    yearMonth,
    statementLines: statementLinesToEvaluate,
    poLines,
    conversionRules,
    vendorAliases,
  });

  await prisma.$transaction(async (tx) => {
    const keepIds = Array.from(preservedAllocationIds);
    await tx.allocation.deleteMany({
      where:
        keepIds.length > 0
          ? { yearMonth, id: { notIn: keepIds } }
          : { yearMonth },
    });
    if (batch.allocations.length > 0) {
      await tx.allocation.createMany({
        data: batch.allocations.map((a) => ({
          yearMonth,
          statementLineId: a.statementLineId,
          poLineId: a.poLineId,
          statementQty: a.statementQty,
          conversionFactor: a.conversionFactor,
          poUnitQty: a.poUnitQty,
          poUnitPriceSnapshot: a.poUnitPriceSnapshot,
          billedPoUnitPrice: a.billedPoUnitPrice,
          unitPriceMatched: a.unitPriceMatched,
          allocatedSupplyAmount: a.allocatedSupplyAmount,
          status: a.status,
          matchScore: a.matchScore,
          reasons: a.reasons,
          explanation: a.explanation,
          inputFingerprint: fingerprintByStmtId.get(a.statementLineId) ?? null,
          decidedBy: a.status === "AUTO" ? "SYSTEM_AUTO" : null,
          decidedAt: a.status === "AUTO" ? new Date() : null,
        })),
      });
    }
  });

  const autoCount = batch.allocations.filter((a) => a.status === "AUTO").length;
  const proposedCount = batch.allocations.filter((a) => a.status === "PROPOSED").length;
  const preservedCount = preservedAllocationIds.size;

  return {
    yearMonth,
    totalAllocations: batch.allocations.length + preservedCount,
    autoCount,
    proposedCount,
    preservedCount,
  };
}

export async function listAllocations(yearMonth: string) {
  return prisma.allocation.findMany({
    where: { yearMonth },
    include: {
      statementLine: {
        include: {
          statement: { include: { vendor: true } },
        },
      },
      poLine: {
        include: {
          order: { include: { vendor: true } },
          allocations: {
            where: { status: { in: ["AUTO", "CONFIRMED"] } },
          },
        },
      },
    },
    orderBy: [
      { status: "asc" },
      { statementLine: { vendorNameRaw: "asc" } },
      { statementLine: { sortOrder: "asc" } },
    ],
  });
}

export class AllocationOverLimitError extends Error {
  readonly code = "ALLOCATION_OVER_LIMIT" as const;
  readonly status = 409 as const;
  constructor(
    public readonly remainingQty: number,
    public readonly requestedQty: number
  ) {
    super(
      `발주 잔량(${remainingQty.toLocaleString("ko-KR")})을 초과하여 배분 확정할 수 없습니다 (요청: ${requestedQty.toLocaleString("ko-KR")}).`
    );
    this.name = "AllocationOverLimitError";
  }
}

export async function decideAllocation(params: {
  allocationId: string;
  action: "CONFIRM" | "REJECT";
  poLineId?: string | null;
  closeRemainingShortage?: boolean;
  remainingAction?: "CLOSE" | "KEEP" | null;
  paymentTypeDecision?: "FREE" | "PAID" | null;
  decidedBy?: string;
  overrideReason?: string | null;
}) {
  const nextStatus = params.action === "CONFIRM" ? "CONFIRMED" : "REJECTED";
  const trimmedReason = params.overrideReason?.trim() || "";
  const effectiveRemainingAction: "CLOSE" | "KEEP" | null =
    params.remainingAction ??
    (params.closeRemainingShortage ? "CLOSE" : null);

  return prisma.$transaction(async (tx) => {
    const existing = await tx.allocation.findUnique({
      where: { id: params.allocationId },
      include: { statementLine: true },
    });
    if (!existing) {
      throw new Error(`배분 기록을 찾을 수 없습니다: ${params.allocationId}`);
    }

    // 항목 6: CLOSED/APPROVED 마감 회차의 배분 확정·거절 차단 (409 PERIOD_LOCKED)
    await assertAllocationPeriodOpen(tx, existing.yearMonth);

    let targetPoLineId =
      params.poLineId !== undefined ? params.poLineId : existing.poLineId;
    let nextAllocatedSupply = existing.allocatedSupplyAmount;
    let nextExplanation = existing.explanation ?? null;

    // 조각 1 #6: 단가 공란 줄에 대해 담당자가 무상/유상을 확정한 경우 StatementLine에 반영
    let updatedStmt = existing.statementLine;
    if (params.action === "CONFIRM" && params.paymentTypeDecision) {
      if (params.paymentTypeDecision === "FREE") {
        updatedStmt = await tx.statementLine.update({
          where: { id: existing.statementLineId },
          data: {
            paymentType: "FREE",
            paymentTypeExplicit: true,
            unitPriceBlank: false,
            billedUnitPrice: 0,
            billedSupplyAmount: 0n,
            billedVatAmount: 0n,
            billedTotalAmount: 0n,
          },
        });
        targetPoLineId = null;
        nextAllocatedSupply = 0n;
      } else {
        updatedStmt = await tx.statementLine.update({
          where: { id: existing.statementLineId },
          data: {
            paymentType: "PAID",
            paymentTypeExplicit: true,
          },
        });
      }
    }

    // 항목 1 + T05 + 4장 불변: 동시 배분 확정 시 발주행(PurchaseOrderLine)을 FOR UPDATE 잠금.
    // 발주 잔량 초과 시 사유가 없으면 409 차단, 사유가 있으면 허용하고 사유·확정자를 기록한다.
    let lockedPoLineName: string | null = null;
    let lockedPoItemId: string | null = null;
    if (params.action === "CONFIRM" && targetPoLineId) {
      const locked = await tx.$queryRaw<
        {
          id: string;
          orderQty: string;
          closedShortageQty: string;
          itemName: string;
          itemId: string | null;
        }[]
      >`
        SELECT id, "orderQty"::text AS "orderQty", "closedShortageQty"::text AS "closedShortageQty",
               "itemName", "itemId"
        FROM "PurchaseOrderLine"
        WHERE id = ${targetPoLineId}
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new Error(`발주 품목행을 찾을 수 없습니다: ${targetPoLineId}`);
      }
      lockedPoLineName = locked[0].itemName;
      lockedPoItemId = locked[0].itemId;

      const otherConfirmed = await tx.allocation.findMany({
        where: {
          poLineId: targetPoLineId,
          id: { not: existing.id },
          status: { in: ["AUTO", "CONFIRMED"] },
        },
        select: { poUnitQty: true },
      });
      const orderQty = Number(locked[0].orderQty);
      const closedShortage = Number(locked[0].closedShortageQty);
      const usedQty = otherConfirmed.reduce((s, a) => s + Number(a.poUnitQty), 0);
      const remainingQty = Math.max(0, orderQty - closedShortage - usedQty);
      const requestedQty = Number(existing.poUnitQty);
      if (requestedQty > remainingQty + 0.0005) {
        if (!trimmedReason) {
          throw new AllocationOverLimitError(remainingQty, requestedQty);
        }
        const tag = `[초과배분 사유: ${trimmedReason}]`;
        nextExplanation = nextExplanation ? `${nextExplanation} | ${tag}` : tag;
      }
    }

    const nextFingerprint = computeStatementLineFingerprint({
      vendorId: updatedStmt.vendorId,
      vendorNameRaw: updatedStmt.vendorNameRaw,
      itemId: updatedStmt.itemId,
      rawItemName: updatedStmt.rawItemName,
      unit: updatedStmt.unit,
      billedQty: Number(updatedStmt.billedQty),
      billedUnitPrice: Number(updatedStmt.billedUnitPrice),
      billedSupplyAmount: updatedStmt.billedSupplyAmount,
      paymentType: updatedStmt.paymentType,
      unitPriceBlank: updatedStmt.unitPriceBlank,
      paymentTypeExplicit: updatedStmt.paymentTypeExplicit,
    });

    const updated = await tx.allocation.update({
      where: { id: existing.id },
      data: {
        status: nextStatus,
        poLineId: targetPoLineId,
        allocatedSupplyAmount: nextAllocatedSupply,
        explanation: nextExplanation,
        inputFingerprint: nextFingerprint,
        remainingQtyAction:
          params.action === "CONFIRM" ? effectiveRemainingAction : null,
        decidedBy: params.decidedBy ?? "SCM_USER",
        decidedAt: new Date(),
      },
      include: {
        statementLine: true,
        poLine: { include: { order: true } },
      },
    });

    // 조각 1 #4: 담당자가 확정한 품명을 업체별 별칭으로 저장해 다음 달부터 사용
    if (
      params.action === "CONFIRM" &&
      targetPoLineId &&
      lockedPoLineName &&
      updatedStmt.vendorId
    ) {
      const stmtNorm = normalizeAliasKey(updatedStmt.rawItemName);
      const poNorm = normalizeAliasKey(lockedPoLineName);
      if (stmtNorm && stmtNorm !== poNorm) {
        await tx.vendorItemAlias.upsert({
          where: {
            vendorId_statementNorm: {
              vendorId: updatedStmt.vendorId,
              statementNorm: stmtNorm,
            },
          },
          update: {
            statementName: updatedStmt.rawItemName,
            poItemName: lockedPoLineName,
            itemId: lockedPoItemId,
            confirmedBy: params.decidedBy ?? "SCM_USER",
          },
          create: {
            vendorId: updatedStmt.vendorId,
            statementName: updatedStmt.rawItemName,
            statementNorm: stmtNorm,
            poItemName: lockedPoLineName,
            itemId: lockedPoItemId,
            confirmedBy: params.decidedBy ?? "SCM_USER",
          },
        });

        if (lockedPoItemId) {
          const item = await tx.item.findUnique({
            where: { id: lockedPoItemId },
            select: { rawNameAliases: true },
          });
          if (item && !item.rawNameAliases.includes(updatedStmt.rawItemName)) {
            await tx.item.update({
              where: { id: lockedPoItemId },
              data: {
                rawNameAliases: [...item.rawNameAliases, updatedStmt.rawItemName],
              },
            });
          }
        }
      }
    }

    if (
      params.action === "CONFIRM" &&
      effectiveRemainingAction === "CLOSE" &&
      targetPoLineId
    ) {
      const poLine = await tx.purchaseOrderLine.findUnique({
        where: { id: targetPoLineId },
        include: {
          allocations: {
            where: { status: { in: ["AUTO", "CONFIRMED"] } },
          },
        },
      });
      if (poLine) {
        const confirmedSum = poLine.allocations.reduce(
          (s, a) => s + Number(a.poUnitQty),
          0
        );
        const shortage = Math.max(0, Number(poLine.orderQty) - confirmedSum);
        await tx.purchaseOrderLine.update({
          where: { id: poLine.id },
          data: { closedShortageQty: shortage },
        });
      }
    }

    return updated;
  });
}

export async function exportWritebackPoExcel(params: {
  buffer: Buffer | Uint8Array;
  yearMonth: string;
}) {
  const allocations = await listAllocations(params.yearMonth);
  const monthNum = Number(params.yearMonth.split("-")[1] || 0);
  const fullTag = `${monthNum}월마감`;

  const tagMap = new Map<string, ExcelTagWritebackItem>();
  const reviewRows: ExcelAllocationReviewRow[] = [];

  for (const a of allocations) {
    reviewRows.push({
      vendorName: a.statementLine.vendorNameRaw,
      itemName: a.statementLine.standardItemName ?? a.statementLine.rawItemName,
      poNumber: a.poLine?.order.poNumber ?? null,
      billedQty: Number(a.statementQty),
      billedSupplyAmount: a.allocatedSupplyAmount,
      status: a.status,
      reasons: a.reasons.join(", "),
      explanation: a.explanation,
    });

    if (
      (a.status === "AUTO" || a.status === "CONFIRMED") &&
      a.poLine?.sourceSheetName &&
      a.poLine?.sourceRowNumber
    ) {
      const confirmedSum = a.poLine.allocations.reduce(
        (s, x) => s + Number(x.poUnitQty),
        0
      );
      const rem = computePoLineRemainingQty({
        orderQty: Number(a.poLine.orderQty),
        confirmedAllocationsPoQty: confirmedSum,
        closedShortageQty: Number(a.poLine.closedShortageQty),
      });
      const tagText =
        rem <= 0.0005
          ? fullTag
          : `${monthNum}월부분(${confirmedSum.toLocaleString()}/${Number(
              a.poLine.orderQty
            ).toLocaleString()})`;

      const key = `${a.poLine.sourceSheetName}__${a.poLine.sourceRowNumber}`;
      tagMap.set(key, {
        sheetName: a.poLine.sourceSheetName,
        rowNumber: a.poLine.sourceRowNumber,
        tagText,
      });
    }
  }

  const outBuffer = await writeClosingTagsToPoExcel({
    buffer: params.buffer,
    yearMonth: params.yearMonth,
    tagWritebacks: Array.from(tagMap.values()),
    reviewRows,
  });

  return {
    fileName: `부자재_발주리스트_${params.yearMonth}_마감태그반영.xlsx`,
    stampedRowCount: tagMap.size,
    reviewRowCount: reviewRows.length,
    buffer: outBuffer,
  };
}
