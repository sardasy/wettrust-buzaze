import { prisma } from "@/lib/prisma";
import type {
  PaymentType,
  Prisma,
  PurchaseOrderStatus,
  ReceiptSource,
  TaxType,
} from "@prisma/client";
import {
  ConfirmationAlreadySentError,
  type ConfirmationReplyWarning,
  DeliveryLocationRequiredError,
  EvidenceRequiredError,
  OverReceiptError,
  OverReturnError,
  ReturnReasonRequiredError,
} from "./errors";
import {
  buildBaseConfirmationNo,
  buildRevisionConfirmationNo,
  calculateLineAmounts,
  computeLineReceiptProgress,
} from "./math";

export interface CreatePurchaseOrderInput {
  poNumber: string;
  vendorId: string;
  orderDate: string;
  requestedDeliveryDate?: string | null;
  deliveryLocation?: string | null;
  note?: string | null;
  lines: {
    lineCode: string;
    itemId?: string | null;
    itemName: string;
    spec?: string | null;
    unit?: string;
    orderQty: number;
    unitPrice: number;
    taxType?: TaxType;
    paymentType?: PaymentType;
    deliveryLocation?: string;
    isConsigned?: boolean;
    sourceSheetName?: string | null;
    sourceRowNumber?: number | null;
    sourceClosingTag?: string | null;
    note?: string | null;
  }[];
}

export async function createPurchaseOrder(input: CreatePurchaseOrderInput) {
  if (input.lines.length === 0) {
    throw new Error("발주 품목행은 최소 1건 이상이어야 합니다.");
  }

  const normalizedLines = input.lines.map((l) => {
    const resolvedLocation = (l.deliveryLocation ?? input.deliveryLocation ?? "").trim();
    if (!resolvedLocation) {
      throw new DeliveryLocationRequiredError(l.lineCode);
    }
    return {
      lineCode: l.lineCode.trim(),
      itemId: l.itemId ?? null,
      itemName: l.itemName.trim(),
      spec: l.spec ?? null,
      unit: l.unit?.trim() || "ea",
      orderQty: l.orderQty,
      unitPrice: l.unitPrice,
      taxType: l.taxType ?? "TAXABLE",
      paymentType: l.paymentType ?? "PAID",
      deliveryLocation: resolvedLocation,
      isConsigned: Boolean(l.isConsigned),
      sourceSheetName: l.sourceSheetName ?? null,
      sourceRowNumber: l.sourceRowNumber ?? null,
      sourceClosingTag: l.sourceClosingTag ?? null,
      note: l.note ?? null,
    };
  });

  const headerLocation =
    (input.deliveryLocation ?? normalizedLines[0]?.deliveryLocation ?? "").trim() || null;

  return prisma.purchaseOrder.create({
    data: {
      poNumber: input.poNumber.trim(),
      vendorId: input.vendorId,
      orderDate: input.orderDate,
      requestedDeliveryDate: input.requestedDeliveryDate ?? null,
      deliveryLocation: headerLocation,
      status: "CONFIRMED",
      note: input.note ?? null,
      lines: {
        create: normalizedLines,
      },
    },
    include: {
      vendor: true,
      lines: true,
    },
  });
}

async function refreshOrderStatus(orderId: string) {
  const order = await prisma.purchaseOrder.findUnique({
    where: { id: orderId },
    include: { lines: { include: { receipts: true } } },
  });
  if (!order) return;

  let anyReceived = false;
  let allCompleted = true;

  for (const line of order.lines) {
    const progress = computeLineReceiptProgress({
      orderQty: Number(line.orderQty),
      receipts: line.receipts.map((r) => ({
        type: r.type,
        quantity: Number(r.quantity),
        status: r.status,
      })),
    });
    if (progress.receivedNetQty > 0) anyReceived = true;
    if (progress.remainingQty > 0.0005) allCompleted = false;
  }

  const nextStatus: PurchaseOrderStatus = allCompleted
    ? "COMPLETED"
    : anyReceived
    ? "PARTIAL_RECEIVED"
    : "CONFIRMED";

  if (order.status !== nextStatus) {
    await prisma.purchaseOrder.update({
      where: { id: orderId },
      data: { status: nextStatus },
    });
  }
}

export async function recordReceipt(input: {
  receiptCode: string;
  poLineId: string;
  receiptDate: string;
  arrivedDate?: string | null;
  quantity: number;
  deliveryLocation?: string | null;
  note?: string | null;
  registeredBy?: string | null;
}) {
  if (input.quantity <= 0) {
    throw new Error("입고 수량은 0보다 커야 합니다.");
  }

  const poLine = await prisma.purchaseOrderLine.findUnique({
    where: { id: input.poLineId },
    include: { receipts: true },
  });
  if (!poLine) {
    throw new Error(`발주행을 찾을 수 없습니다: ${input.poLineId}`);
  }

  const orderQty = Number(poLine.orderQty);
  const progress = computeLineReceiptProgress({
    orderQty,
    receipts: poLine.receipts.map((r) => ({
      type: r.type,
      quantity: Number(r.quantity),
      status: r.status,
    })),
  });

  // Fitness ②: Block over-receipt (allow 0.0005 float tolerance for 3-decimal quantities)
  if (progress.receivedNetQty + input.quantity > orderQty + 0.0005) {
    throw new OverReceiptError({
      lineCode: poLine.lineCode,
      orderQty,
      currentReceivedQty: progress.receivedNetQty,
      attemptedQty: input.quantity,
    });
  }

  const created = await prisma.receipt.create({
    data: {
      receiptCode: input.receiptCode.trim(),
      poLineId: poLine.id,
      receiptDate: input.receiptDate,
      arrivedDate: input.arrivedDate ?? null,
      type: "RECEIPT",
      source: "MANUAL",
      quantity: input.quantity,
      status: "CONFIRMED",
      deliveryLocation: input.deliveryLocation ?? poLine.deliveryLocation ?? null,
      note: input.note ?? null,
      registeredBy: input.registeredBy ?? null,
    },
  });

  await refreshOrderStatus(poLine.orderId);
  return created;
}

export async function recordReturn(input: {
  receiptCode: string;
  poLineId: string;
  receiptDate: string;
  quantity: number;
  returnReason: string;
  note?: string | null;
}) {
  if (input.quantity <= 0) {
    throw new Error("반품 수량은 0보다 커야 합니다.");
  }
  if (!input.returnReason || !input.returnReason.trim()) {
    throw new ReturnReasonRequiredError();
  }

  const poLine = await prisma.purchaseOrderLine.findUnique({
    where: { id: input.poLineId },
    include: { receipts: true },
  });
  if (!poLine) {
    throw new Error(`발주행을 찾을 수 없습니다: ${input.poLineId}`);
  }

  const progress = computeLineReceiptProgress({
    orderQty: Number(poLine.orderQty),
    receipts: poLine.receipts.map((r) => ({
      type: r.type,
      quantity: Number(r.quantity),
      status: r.status,
    })),
  });

  if (input.quantity > progress.receivedNetQty + 0.0005) {
    throw new OverReturnError({
      lineCode: poLine.lineCode,
      currentReceivedQty: progress.receivedNetQty,
      attemptedReturnQty: input.quantity,
    });
  }

  const created = await prisma.receipt.create({
    data: {
      receiptCode: input.receiptCode.trim(),
      poLineId: poLine.id,
      receiptDate: input.receiptDate,
      type: "RETURN",
      source: "EXCEPTION_RETURN",
      quantity: input.quantity,
      status: "CONFIRMED",
      returnReason: input.returnReason.trim(),
      note: input.note ?? null,
    },
  });

  await refreshOrderStatus(poLine.orderId);
  return created;
}

export type ExceptionReceiptKind = "SHORTAGE" | "DEFECT" | "RETURN";

export async function recordExceptionReceipt(input: {
  receiptCode?: string;
  poLineId: string;
  receiptDate: string;
  exceptionType: ExceptionReceiptKind;
  quantity: number;
  reason: string;
  evidenceRef: string;
  note?: string | null;
}) {
  if (input.quantity <= 0) {
    throw new Error("예외 입고 수량은 0보다 커야 합니다.");
  }
  if (!input.reason?.trim() || !input.evidenceRef?.trim()) {
    throw new EvidenceRequiredError();
  }

  const poLine = await prisma.purchaseOrderLine.findUnique({
    where: { id: input.poLineId },
    include: { receipts: true },
  });
  if (!poLine) {
    throw new Error(`발주행을 찾을 수 없습니다: ${input.poLineId}`);
  }

  const sourceMap: Record<ExceptionReceiptKind, ReceiptSource> = {
    SHORTAGE: "EXCEPTION_SHORTAGE",
    DEFECT: "EXCEPTION_DEFECT",
    RETURN: "EXCEPTION_RETURN",
  };
  const labelMap: Record<ExceptionReceiptKind, string> = {
    SHORTAGE: "부족",
    DEFECT: "불량",
    RETURN: "반품",
  };

  if (input.exceptionType === "RETURN") {
    const progress = computeLineReceiptProgress({
      orderQty: Number(poLine.orderQty),
      receipts: poLine.receipts.map((r) => ({
        type: r.type,
        quantity: Number(r.quantity),
        status: r.status,
      })),
    });
    if (progress.receivedNetQty > 0 && input.quantity > progress.receivedNetQty + 0.0005) {
      throw new OverReturnError({
        lineCode: poLine.lineCode,
        currentReceivedQty: progress.receivedNetQty,
        attemptedReturnQty: input.quantity,
      });
    }
  }

  const receiptCode =
    input.receiptCode?.trim() ||
    `EX-${input.exceptionType.slice(0, 3)}-${Date.now().toString().slice(-6)}`;

  const created = await prisma.receipt.create({
    data: {
      receiptCode,
      poLineId: poLine.id,
      receiptDate: input.receiptDate,
      type: "RETURN",
      source: sourceMap[input.exceptionType],
      quantity: input.quantity,
      status: "CONFIRMED",
      returnReason: `[${labelMap[input.exceptionType]}] ${input.reason.trim()}`,
      evidenceRef: input.evidenceRef.trim(),
      deliveryLocation: poLine.deliveryLocation || null,
      note: input.note?.trim() || null,
    },
    include: {
      poLine: {
        include: {
          order: { include: { vendor: true } },
        },
      },
    },
  });

  await refreshOrderStatus(poLine.orderId);
  return created;
}

async function buildConfirmationLinesData(yearMonth: string, vendorId: string) {
  const receipts = await prisma.receipt.findMany({
    where: {
      status: "CONFIRMED",
      receiptDate: { startsWith: `${yearMonth}-` },
      poLine: { order: { vendorId } },
    },
    include: {
      poLine: {
        include: { order: true },
      },
    },
    orderBy: [{ receiptDate: "asc" }, { receiptCode: "asc" }],
  });

  let supplyTotal = 0n;
  let vatTotal = 0n;
  let grandTotal = 0n;

  const linesData = receipts.map((r) => {
    const netQty = r.type === "RETURN" ? -Number(r.quantity) : Number(r.quantity);
    const { supplyAmount, vatAmount, totalAmount } = calculateLineAmounts({
      netQty,
      unitPrice: Number(r.poLine.unitPrice),
      taxType: r.poLine.taxType,
    });
    supplyTotal += supplyAmount;
    vatTotal += vatAmount;
    grandTotal += totalAmount;

    return {
      receiptId: r.id,
      poLineId: r.poLineId,
      poNumber: r.poLine.order.poNumber,
      receiptDate: r.receiptDate,
      type: r.type,
      itemName: r.poLine.itemName,
      spec: r.poLine.spec,
      unit: r.poLine.unit,
      netQty,
      unitPrice: Number(r.poLine.unitPrice),
      supplyAmount,
      vatAmount,
      totalAmount,
      taxType: r.poLine.taxType,
      paymentType: r.poLine.paymentType,
      isUnordered: false,
      returnReason: r.returnReason,
    };
  });

  return { linesData, supplyTotal, vatTotal, grandTotal };
}

export async function generateClosingConfirmation(params: {
  yearMonth: string;
  vendorId: string;
}) {
  const vendor = await prisma.vendor.findUnique({
    where: { id: params.vendorId },
  });
  if (!vendor) {
    throw new Error(`업체를 찾을 수 없습니다: ${params.vendorId}`);
  }

  const vendorCode = vendor.code ?? vendor.businessRegNoDigits.slice(-4);
  const baseNo = buildBaseConfirmationNo(params.yearMonth, vendorCode);

  const existingActive = await prisma.closingConfirmation.findFirst({
    where: {
      yearMonth: params.yearMonth,
      vendorId: params.vendorId,
      status: { in: ["DRAFT", "SENT", "REPLIED"] },
    },
    orderBy: { revision: "desc" },
  });

  if (existingActive && (existingActive.status === "SENT" || existingActive.status === "REPLIED")) {
    throw new ConfirmationAlreadySentError(existingActive.confirmationNo);
  }

  const { linesData, supplyTotal, vatTotal, grandTotal } =
    await buildConfirmationLinesData(params.yearMonth, params.vendorId);

  if (existingActive && existingActive.status === "DRAFT") {
    return prisma.$transaction(async (tx) => {
      await tx.closingConfirmationLine.deleteMany({
        where: { confirmationId: existingActive.id },
      });
      return tx.closingConfirmation.update({
        where: { id: existingActive.id },
        data: {
          supplyAmount: supplyTotal,
          vatAmount: vatTotal,
          totalAmount: grandTotal,
          lineCount: linesData.length,
          lines: { create: linesData },
        },
        include: { vendor: true, lines: true },
      });
    });
  }

  return prisma.closingConfirmation.create({
    data: {
      confirmationNo: buildRevisionConfirmationNo(baseNo, 0),
      baseNo,
      revision: 0,
      yearMonth: params.yearMonth,
      vendorId: params.vendorId,
      status: "DRAFT",
      supplyAmount: supplyTotal,
      vatAmount: vatTotal,
      totalAmount: grandTotal,
      lineCount: linesData.length,
      lines: { create: linesData },
    },
    include: { vendor: true, lines: true },
  });
}

export async function markConfirmationSent(confirmationId: string) {
  const conf = await prisma.closingConfirmation.findUnique({
    where: { id: confirmationId },
  });
  if (!conf) {
    throw new Error(`마감확인서를 찾을 수 없습니다: ${confirmationId}`);
  }
  if (conf.status !== "DRAFT") {
    throw new Error(`초안(DRAFT) 상태의 확인서만 발송 처리할 수 있습니다 (현재: ${conf.status}).`);
  }

  return prisma.closingConfirmation.update({
    where: { id: confirmationId },
    data: {
      status: "SENT",
      sentAt: new Date(),
    },
    include: { vendor: true, lines: true },
  });
}

export interface ConfirmationReplyLineInput {
  poLineId?: string | null;
  itemName: string;
  spec?: string | null;
  unit?: string;
  repliedQty: number;
  unitPrice: number;
  taxType?: TaxType;
  paymentType?: PaymentType;
}

/**
 * Primary receipt confirmation path:
 * Vendor closing confirmation reply quantities automatically confirm receipts (`CONFIRMATION_REPLY`).
 * Auto-checks (non-blocking WARNINGs):
 * - repliedQty > PO remainingQty -> WARNING (`REPLY_EXCEEDS_PO_REMAINING`)
 * - !poLineId (un-ordered item billed) -> WARNING (`UNORDERED_ITEM_BILLED`)
 */
export async function submitConfirmationReply(params: {
  confirmationId: string;
  replyDate: string;
  lines: ConfirmationReplyLineInput[];
}) {
  if (params.lines.length === 0) {
    throw new Error("업체 회신 수량 품목은 최소 1건 이상이어야 합니다.");
  }

  const conf = await prisma.closingConfirmation.findUnique({
    where: { id: params.confirmationId },
    include: { vendor: true },
  });
  if (!conf) {
    throw new Error(`마감확인서를 찾을 수 없습니다: ${params.confirmationId}`);
  }
  if (conf.status === "SUPERSEDED") {
    throw new Error("대체 완료(SUPERSEDED)된 확인서에는 회신을 입력할 수 없습니다.");
  }

  const poLineIds = params.lines
    .map((l) => l.poLineId)
    .filter((id): id is string => Boolean(id));

  const poLines = poLineIds.length
    ? await prisma.purchaseOrderLine.findMany({
        where: { id: { in: poLineIds } },
        include: {
          order: true,
          receipts: true,
        },
      })
    : [];
  const poLineMap = new Map(poLines.map((l) => [l.id, l]));

  const warnings: ConfirmationReplyWarning[] = [];
  const affectedOrderIds = new Set<string>();

  const result = await prisma.$transaction(async (tx) => {
    // Clear any prior CONFIRMATION_REPLY receipts linked to this confirmation if re-submitting
    await tx.receipt.deleteMany({
      where: {
        confirmationId: conf.id,
        source: "CONFIRMATION_REPLY",
      },
    });
    await tx.closingConfirmationLine.deleteMany({
      where: { confirmationId: conf.id },
    });

    let supplyTotal = 0n;
    let vatTotal = 0n;
    let grandTotal = 0n;

    const lineCreates: Prisma.ClosingConfirmationLineCreateWithoutConfirmationInput[] = [];

    let seq = 1;
    for (const row of params.lines) {
      if (row.repliedQty <= 0) {
        throw new Error(`회신 수량은 0보다 커야 합니다 (${row.itemName}).`);
      }

      if (row.poLineId) {
        const poLine = poLineMap.get(row.poLineId);
        if (!poLine) {
          throw new Error(`발주행을 찾을 수 없습니다: ${row.poLineId}`);
        }
        affectedOrderIds.add(poLine.orderId);

        const priorReceipts = poLine.receipts.filter(
          (r) => !(r.confirmationId === conf.id && r.source === "CONFIRMATION_REPLY")
        );
        const progress = computeLineReceiptProgress({
          orderQty: Number(poLine.orderQty),
          receipts: priorReceipts.map((r) => ({
            type: r.type,
            quantity: Number(r.quantity),
            status: r.status,
          })),
        });

        // Auto-check 1: 회신 수량 > 발주 잔량 -> WARNING (do not block)
        if (row.repliedQty > progress.remainingQty + 0.0005) {
          warnings.push({
            code: "REPLY_EXCEEDS_PO_REMAINING",
            severity: "WARNING",
            poLineId: poLine.id,
            poNumber: poLine.order.poNumber,
            itemName: poLine.itemName,
            repliedQty: row.repliedQty,
            remainingQty: progress.remainingQty,
            message: `[초과 회신] ${poLine.order.poNumber} / ${poLine.itemName}: 회신 수량 ${row.repliedQty.toLocaleString()} > 발주 잔량 ${progress.remainingQty.toLocaleString()}`,
          });
        }

        const receiptCode = `CR-${conf.confirmationNo}-${String(seq++).padStart(2, "0")}`;
        const createdReceipt = await tx.receipt.create({
          data: {
            receiptCode,
            poLineId: poLine.id,
            receiptDate: params.replyDate,
            type: "RECEIPT",
            source: "CONFIRMATION_REPLY",
            quantity: row.repliedQty,
            status: "CONFIRMED",
            confirmationId: conf.id,
            deliveryLocation: poLine.deliveryLocation || null,
            note: `마감확인서(${conf.confirmationNo}) 회신 확정`,
          },
        });

        const taxType = row.taxType ?? poLine.taxType;
        const unitPrice = row.unitPrice ?? Number(poLine.unitPrice);
        const amounts = calculateLineAmounts({
          netQty: row.repliedQty,
          unitPrice,
          taxType,
        });
        supplyTotal += amounts.supplyAmount;
        vatTotal += amounts.vatAmount;
        grandTotal += amounts.totalAmount;

        lineCreates.push({
          receiptId: createdReceipt.id,
          poLineId: poLine.id,
          poNumber: poLine.order.poNumber,
          receiptDate: params.replyDate,
          type: "RECEIPT",
          itemName: poLine.itemName,
          spec: poLine.spec,
          unit: poLine.unit,
          netQty: row.repliedQty,
          unitPrice,
          supplyAmount: amounts.supplyAmount,
          vatAmount: amounts.vatAmount,
          totalAmount: amounts.totalAmount,
          taxType,
          paymentType: row.paymentType ?? poLine.paymentType,
          isUnordered: false,
        });
      } else {
        // Auto-check 2: 발주 없는 품목 청구 -> WARNING (record in confirmation & flag)
        const taxType = row.taxType ?? conf.vendor.taxType;
        const amounts = calculateLineAmounts({
          netQty: row.repliedQty,
          unitPrice: row.unitPrice,
          taxType,
        });
        supplyTotal += amounts.supplyAmount;
        vatTotal += amounts.vatAmount;
        grandTotal += amounts.totalAmount;

        warnings.push({
          code: "UNORDERED_ITEM_BILLED",
          severity: "WARNING",
          poLineId: null,
          poNumber: null,
          itemName: row.itemName.trim(),
          repliedQty: row.repliedQty,
          message: `[미발주 청구] 발주 내역이 없는 품목 '${row.itemName.trim()}' (${row.repliedQty.toLocaleString()} ${row.unit || "ea"}, 공급가액 ${amounts.supplyAmount.toLocaleString()}원) 청구`,
        });

        lineCreates.push({
          receiptId: null,
          poLineId: null,
          poNumber: "미발주",
          receiptDate: params.replyDate,
          type: "RECEIPT",
          itemName: row.itemName.trim(),
          spec: row.spec ?? null,
          unit: row.unit?.trim() || "ea",
          netQty: row.repliedQty,
          unitPrice: row.unitPrice,
          supplyAmount: amounts.supplyAmount,
          vatAmount: amounts.vatAmount,
          totalAmount: amounts.totalAmount,
          taxType,
          paymentType: row.paymentType ?? "PAID",
          isUnordered: true,
        });
      }
    }

    const updated = await tx.closingConfirmation.update({
      where: { id: conf.id },
      data: {
        status: "REPLIED",
        repliedAt: new Date(),
        sentAt: conf.sentAt ?? new Date(),
        replyWarnings: warnings as unknown as Prisma.InputJsonValue,
        supplyAmount: supplyTotal,
        vatAmount: vatTotal,
        totalAmount: grandTotal,
        lineCount: lineCreates.length,
        lines: { create: lineCreates },
      },
      include: { vendor: true, lines: true },
    });

    return { confirmation: updated, warnings };
  });

  for (const orderId of affectedOrderIds) {
    await refreshOrderStatus(orderId);
  }

  return result;
}

export async function reviseClosingConfirmation(params: {
  confirmationId: string;
  revisionReason: string;
}) {
  if (!params.revisionReason || !params.revisionReason.trim()) {
    throw new Error("수정본 생성 사유를 입력해 주세요.");
  }

  const prev = await prisma.closingConfirmation.findUnique({
    where: { id: params.confirmationId },
  });
  if (!prev) {
    throw new Error(`마감확인서를 찾을 수 없습니다: ${params.confirmationId}`);
  }
  if (prev.status !== "SENT" && prev.status !== "REPLIED") {
    throw new Error("발송 완료(SENT) 또는 회신 완료(REPLIED) 상태의 확인서만 수정본(-R1)을 생성할 수 있습니다.");
  }

  const nextRevision = prev.revision + 1;
  const nextConfirmationNo = buildRevisionConfirmationNo(prev.baseNo, nextRevision);
  const { linesData, supplyTotal, vatTotal, grandTotal } =
    await buildConfirmationLinesData(prev.yearMonth, prev.vendorId);

  return prisma.$transaction(async (tx) => {
    await tx.closingConfirmation.update({
      where: { id: prev.id },
      data: { status: "SUPERSEDED" },
    });

    return tx.closingConfirmation.create({
      data: {
        confirmationNo: nextConfirmationNo,
        baseNo: prev.baseNo,
        revision: nextRevision,
        yearMonth: prev.yearMonth,
        vendorId: prev.vendorId,
        status: "DRAFT",
        supplyAmount: supplyTotal,
        vatAmount: vatTotal,
        totalAmount: grandTotal,
        lineCount: linesData.length,
        revisionReason: params.revisionReason.trim(),
        parentId: prev.id,
        lines: { create: linesData },
      },
      include: { vendor: true, lines: true },
    });
  });
}
