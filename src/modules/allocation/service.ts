import { prisma } from "@/lib/prisma";
import { listStatementLines } from "@/modules/statement";
import { writeClosingTagsToPoExcel } from "./excel-writeback";
import { computePoLineRemainingQty } from "./matcher";
import { runAllocationBatch } from "./policy";
import type {
  AllocatablePoLine,
  AllocatableStatementLine,
  ExcelAllocationReviewRow,
  ExcelTagWritebackItem,
  UnitConversionRule,
} from "./types";

export async function executeMonthlyAllocation(yearMonth: string) {
  const [stmtRows, poOrders, conversions] = await Promise.all([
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
  ]);

  if (stmtRows.length === 0) {
    throw new Error(`${yearMonth}월 거래명세서 데이터가 없습니다. 먼저 명세서 엑셀을 업로드해 주세요.`);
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
      priorConfirmedPoQty: line.allocations.reduce(
        (s, a) => s + Number(a.poUnitQty),
        0
      ),
      closedShortageQty: Number(line.closedShortageQty),
      sourceClosingTag: line.sourceClosingTag,
      sourceSheetName: line.sourceSheetName,
      sourceRowNumber: line.sourceRowNumber,
    }))
  );

  const statementLines: AllocatableStatementLine[] = stmtRows.map((s) => ({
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

  const batch = runAllocationBatch({
    yearMonth,
    statementLines,
    poLines,
    conversionRules,
  });

  await prisma.$transaction(async (tx) => {
    await tx.allocation.deleteMany({ where: { yearMonth } });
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
          decidedBy: a.status === "AUTO" ? "SYSTEM_AUTO" : null,
          decidedAt: a.status === "AUTO" ? new Date() : null,
        })),
      });
    }
  });

  const autoCount = batch.allocations.filter((a) => a.status === "AUTO").length;
  const proposedCount = batch.allocations.filter((a) => a.status === "PROPOSED").length;

  return {
    yearMonth,
    totalAllocations: batch.allocations.length,
    autoCount,
    proposedCount,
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

export async function decideAllocation(params: {
  allocationId: string;
  action: "CONFIRM" | "REJECT";
  poLineId?: string | null;
  closeRemainingShortage?: boolean;
  decidedBy?: string;
}) {
  const existing = await prisma.allocation.findUnique({
    where: { id: params.allocationId },
    include: { poLine: { include: { allocations: true } } },
  });
  if (!existing) {
    throw new Error(`배분 기록을 찾을 수 없습니다: ${params.allocationId}`);
  }

  const nextStatus = params.action === "CONFIRM" ? "CONFIRMED" : "REJECTED";
  const targetPoLineId =
    params.poLineId !== undefined ? params.poLineId : existing.poLineId;

  return prisma.$transaction(async (tx) => {
    const updated = await tx.allocation.update({
      where: { id: existing.id },
      data: {
        status: nextStatus,
        poLineId: targetPoLineId,
        decidedBy: params.decidedBy ?? "SCM_USER",
        decidedAt: new Date(),
      },
      include: {
        statementLine: true,
        poLine: { include: { order: true } },
      },
    });

    if (params.action === "CONFIRM" && params.closeRemainingShortage && targetPoLineId) {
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
