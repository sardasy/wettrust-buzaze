import { prisma } from "@/lib/prisma";
import { calculateLineAmounts, computeLineReceiptProgress } from "./math";

/**
 * STRICT READ-ONLY PROJECTION MODULE FOR PROCUREMENT.
 * `src/modules/closing` is allowed to import ONLY this file (enforced by dependency-cruiser).
 */

export async function listPurchaseOrders() {
  const orders = await prisma.purchaseOrder.findMany({
    include: {
      vendor: true,
      lines: {
        include: {
          receipts: true,
          allocations: {
            where: { status: { in: ["AUTO", "CONFIRMED"] } },
          },
        },
        orderBy: { lineCode: "asc" },
      },
    },
    orderBy: [{ orderDate: "desc" }, { poNumber: "asc" }],
  });

  return orders.map((o) => ({
    ...o,
    lines: o.lines.map((l) => {
      const progress = computeLineReceiptProgress({
        orderQty: Number(l.orderQty),
        receipts: l.receipts.map((r) => ({
          type: r.type,
          quantity: Number(r.quantity),
          status: r.status,
        })),
      });
      const allocatedPoQty = l.allocations.reduce(
        (s, a) => s + Number(a.poUnitQty),
        0
      );
      const effectiveNet = Math.max(progress.receivedNetQty, allocatedPoQty);
      const effectiveRemaining = Math.max(
        0,
        Math.round(
          (Number(l.orderQty) - effectiveNet - Number(l.closedShortageQty)) * 1_000_000
        ) / 1_000_000
      );
      return {
        ...l,
        ...progress,
        receivedNetQty: effectiveNet,
        remainingQty: effectiveRemaining,
      };
    }),
  }));
}

export async function listReceipts(yearMonth?: string) {
  return prisma.receipt.findMany({
    where: yearMonth
      ? { receiptDate: { startsWith: `${yearMonth}-` } }
      : undefined,
    include: {
      poLine: {
        include: {
          order: {
            include: { vendor: true },
          },
        },
      },
    },
    orderBy: [{ receiptDate: "asc" }, { receiptCode: "asc" }],
  });
}

export async function listClosingConfirmations(yearMonth?: string) {
  return prisma.closingConfirmation.findMany({
    where: yearMonth ? { yearMonth } : undefined,
    include: {
      vendor: true,
      lines: {
        orderBy: [{ receiptDate: "asc" }, { id: "asc" }],
      },
    },
    orderBy: [{ yearMonth: "desc" }, { vendor: { name: "asc" } }, { revision: "desc" }],
  });
}

export interface MonthlyVendorProcurementSummary {
  vendorId: string;
  vendorName: string;
  businessRegNo: string;
  supplyAmount: bigint;
  vatAmount: bigint;
  totalAmount: bigint;
  lineCount: number;
  activeConfirmationNo: string | null;
}

export async function getMonthlyConfirmedVendorTotals(
  yearMonth: string
): Promise<MonthlyVendorProcurementSummary[]> {
  const receipts = await prisma.receipt.findMany({
    where: {
      status: "CONFIRMED",
      receiptDate: { startsWith: `${yearMonth}-` },
    },
    include: {
      poLine: {
        include: {
          order: { include: { vendor: true } },
        },
      },
    },
  });

  const confirmations = await prisma.closingConfirmation.findMany({
    where: {
      yearMonth,
      status: { in: ["DRAFT", "SENT", "REPLIED"] },
    },
    orderBy: { revision: "desc" },
  });
  const activeConfByVendor = new Map<string, string>();
  for (const c of confirmations) {
    if (!activeConfByVendor.has(c.vendorId)) {
      activeConfByVendor.set(c.vendorId, c.confirmationNo);
    }
  }

  const byVendor = new Map<string, MonthlyVendorProcurementSummary>();
  for (const r of receipts) {
    const vendor = r.poLine.order.vendor;
    const netQty = r.type === "RETURN" ? -Number(r.quantity) : Number(r.quantity);
    const amounts = calculateLineAmounts({
      netQty,
      unitPrice: Number(r.poLine.unitPrice),
      taxType: r.poLine.taxType,
    });

    let bucket = byVendor.get(vendor.id);
    if (!bucket) {
      bucket = {
        vendorId: vendor.id,
        vendorName: vendor.name,
        businessRegNo: vendor.businessRegNo,
        supplyAmount: 0n,
        vatAmount: 0n,
        totalAmount: 0n,
        lineCount: 0,
        activeConfirmationNo: activeConfByVendor.get(vendor.id) ?? null,
      };
      byVendor.set(vendor.id, bucket);
    }
    bucket.supplyAmount += amounts.supplyAmount;
    bucket.vatAmount += amounts.vatAmount;
    bucket.totalAmount += amounts.totalAmount;
    bucket.lineCount += 1;
  }

  return Array.from(byVendor.values()).sort((a, b) =>
    a.vendorName.localeCompare(b.vendorName, "ko-KR")
  );
}

export interface OverdueUnrepliedOrderItem {
  poId: string;
  poNumber: string;
  poLineId: string;
  lineCode: string;
  vendorId: string;
  vendorName: string;
  itemName: string;
  spec: string | null;
  unit: string;
  deliveryLocation: string;
  isConsigned: boolean;
  orderDate: string;
  requestedDeliveryDate: string;
  orderQty: number;
  receivedNetQty: number;
  remainingQty: number;
  daysPastRequest: number;
  overdueDays: number;
  hasConfirmationReply: boolean;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function parseYmdUtc(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  return Date.UTC(y, (m || 1) - 1, d || 1);
}

/**
 * Weekly Overdue Unreplied PO List:
 * Flags PO lines where (referenceDate - requestedDeliveryDate) > 14 days
 * and remainingQty > 0 (not yet confirmed via closing confirmation reply).
 */
export async function listOverdueUnrepliedOrders(
  referenceDate?: Date | string,
  thresholdDays = 14
): Promise<OverdueUnrepliedOrderItem[]> {
  const refYmd =
    typeof referenceDate === "string"
      ? referenceDate
      : (referenceDate ?? new Date()).toISOString().slice(0, 10);
  const refUtc = parseYmdUtc(refYmd);

  const orders = await prisma.purchaseOrder.findMany({
    where: {
      status: { not: "CANCELLED" },
    },
    include: {
      vendor: true,
      lines: {
        include: {
          receipts: true,
          allocations: {
            where: { status: { in: ["AUTO", "CONFIRMED"] } },
          },
        },
        orderBy: { lineCode: "asc" },
      },
    },
  });

  const overdue: OverdueUnrepliedOrderItem[] = [];

  for (const order of orders) {
    const baseDate = order.requestedDeliveryDate || order.orderDate;
    const daysPastRequest = Math.floor((refUtc - parseYmdUtc(baseDate)) / MS_PER_DAY);
    if (daysPastRequest <= thresholdDays) continue;

    for (const line of order.lines) {
      // Skip lines already tagged as closed in the original cumulative PO Excel (e.g. 10월마감)
      if (line.sourceClosingTag && line.sourceClosingTag.includes("마감")) {
        continue;
      }

      const progress = computeLineReceiptProgress({
        orderQty: Number(line.orderQty),
        receipts: line.receipts.map((r) => ({
          type: r.type,
          quantity: Number(r.quantity),
          status: r.status,
        })),
      });
      const allocatedPoQty = line.allocations.reduce(
        (s, a) => s + Number(a.poUnitQty),
        0
      );
      const effectiveNet = Math.max(progress.receivedNetQty, allocatedPoQty);
      const effectiveRemaining = Math.max(
        0,
        Math.round(
          (Number(line.orderQty) - effectiveNet - Number(line.closedShortageQty)) * 1_000_000
        ) / 1_000_000
      );
      if (effectiveRemaining <= 0.0005) continue;

      const hasConfirmationReply =
        line.receipts.some(
          (r) => r.status === "CONFIRMED" && r.source === "CONFIRMATION_REPLY"
        ) || allocatedPoQty > 0;

      overdue.push({
        poId: order.id,
        poNumber: order.poNumber,
        poLineId: line.id,
        lineCode: line.lineCode,
        vendorId: order.vendorId,
        vendorName: order.vendor.name,
        itemName: line.itemName,
        spec: line.spec,
        unit: line.unit,
        deliveryLocation: line.deliveryLocation,
        isConsigned: line.isConsigned,
        orderDate: order.orderDate,
        requestedDeliveryDate: baseDate,
        orderQty: Number(line.orderQty),
        receivedNetQty: effectiveNet,
        remainingQty: effectiveRemaining,
        daysPastRequest,
        overdueDays: daysPastRequest - thresholdDays,
        hasConfirmationReply,
      });
    }
  }

  return overdue.sort((a, b) => b.daysPastRequest - a.daysPastRequest);
}

export async function listExceptionReceipts(yearMonth?: string) {
  return prisma.receipt.findMany({
    where: {
      source: {
        in: ["MANUAL", "EXCEPTION_SHORTAGE", "EXCEPTION_DEFECT", "EXCEPTION_RETURN"],
      },
      ...(yearMonth ? { receiptDate: { startsWith: `${yearMonth}-` } } : {}),
    },
    include: {
      poLine: {
        include: {
          order: { include: { vendor: true } },
        },
      },
    },
    orderBy: [{ receiptDate: "desc" }, { createdAt: "desc" }],
  });
}
