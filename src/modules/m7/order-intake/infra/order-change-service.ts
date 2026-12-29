import { prisma } from "@/lib/prisma";
import { orderChangeBlockers, planOrderChange, type OrderChangePlan } from "../order-change";
import { canTransitionQueueStatus, normalizeOrderNo, QUEUE_STATUS_LABELS } from "../rules";
import type { OrderChangeAction, OrderIntakeQueueStatus, ParsedOrderSnapshot } from "../types";
import { loadBaselineSnapshot, OrderIntakeError, parseIsoDateStrict } from "./service";

const ACTION_LABELS: Record<OrderChangeAction, string> = {
  APPLY: "변경 적용",
  CANCEL_ORDER: "주문 취소",
  REJECT: "기각",
  PRODUCTION_ADJUSTED: "생산발주 조정 완료",
};

export interface ResolveOrderChangeInput {
  queueItemId: string;
  action: OrderChangeAction;
  reason: string;
  linkedCustomerOrderId?: string | null;
  linkedOrderNo?: string | null;
  /** 스캔(OCR) 발주서를 원본 PDF와 대조했음 */
  confirmOriginalVerified?: boolean;
  actor: string;
}

/** 큐 항목이 가리키는 주문을 정한다. 이미 연결된 항목은 다른 주문으로 바꿀 수 없다. */
async function resolveOrderId(input: ResolveOrderChangeInput): Promise<string> {
  const q = await prisma.orderIntakeQueueItem.findUnique({
    where: { id: input.queueItemId },
    select: { linkedCustomerOrderId: true },
  });
  if (!q) throw new OrderIntakeError("NOT_FOUND", "대기 큐 항목을 찾을 수 없습니다.", 404);

  const requestedId = input.linkedCustomerOrderId?.trim() || null;
  if (q.linkedCustomerOrderId) {
    if (requestedId && requestedId !== q.linkedCustomerOrderId) {
      throw new OrderIntakeError("ORDER_LINK_MISMATCH", "이미 다른 주문에 연결된 요청입니다. 새로고침 후 다시 확인하세요.", 409);
    }
    return q.linkedCustomerOrderId;
  }
  if (requestedId) return requestedId;

  const orderNo = normalizeOrderNo(input.linkedOrderNo);
  if (!orderNo) {
    throw new OrderIntakeError("ORDER_LINK_REQUIRED", "연결된 주문이 없습니다. 대상 주문번호를 입력하세요.", 400);
  }
  const matches = await prisma.customerOrder.findMany({
    where: { normalizedOrderNo: orderNo },
    select: { id: true },
    take: 2,
  });
  if (matches.length === 0) {
    throw new OrderIntakeError("ORDER_NOT_FOUND", `주문번호 ${orderNo}에 해당하는 주문이 없습니다.`, 404);
  }
  if (matches.length > 1) {
    throw new OrderIntakeError("ORDER_AMBIGUOUS", `주문번호 ${orderNo}가 여러 고객사에 있어 대상을 정할 수 없습니다.`, 409);
  }
  return matches[0].id;
}

/**
 * 변경·취소 요청을 처리한다 (ADR-003). 주문 수정, 수정 이력, 큐 종결을 한 트랜잭션으로 묶는다.
 * 생산발주 전환과 같은 CustomerOrder 행을 잠그므로 둘은 항상 순서대로 실행된다.
 */
export async function resolveOrderChange(input: ResolveOrderChangeInput) {
  const reason = input.reason.trim();
  if (!reason) throw new OrderIntakeError("REASON_REQUIRED", "처리 사유를 입력하세요.", 400);
  const orderId = await resolveOrderId(input);

  return prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} FOR UPDATE`;
      if (locked.length === 0) throw new OrderIntakeError("ORDER_NOT_FOUND", "연결할 주문을 찾을 수 없습니다.", 404);
      await tx.$queryRaw`SELECT "id" FROM "OrderIntakeQueueItem" WHERE "id" = ${input.queueItemId} FOR UPDATE`;

      const q = await tx.orderIntakeQueueItem.findUniqueOrThrow({ where: { id: input.queueItemId } });
      const order = await tx.customerOrder.findUniqueOrThrow({
        where: { id: orderId },
        include: { lines: { orderBy: { lineNo: "asc" } } },
      });
      const status = q.status as OrderIntakeQueueStatus;
      const isAdjusting = status === "NEEDS_PRODUCTION_ADJUST";

      if (q.linkedCustomerOrderId && q.linkedCustomerOrderId !== orderId) {
        throw new OrderIntakeError("ORDER_LINK_MISMATCH", "다른 작업에서 연결 주문이 바뀌었습니다. 새로고침 후 다시 확인하세요.", 409);
      }
      const invalidAction =
        !canTransitionQueueStatus(status, "CHANGE_CONFIRMED") ||
        (isAdjusting ? input.action === "APPLY" || input.action === "CANCEL_ORDER" : input.action === "PRODUCTION_ADJUSTED");
      if (invalidAction) {
        throw new OrderIntakeError(
          "INVALID_QUEUE_TRANSITION",
          `현재 상태(${QUEUE_STATUS_LABELS[status]})에서는 '${ACTION_LABELS[input.action]}' 처리를 할 수 없습니다.`,
          409
        );
      }

      const saveQueue = (data: {
        status: "CHANGE_CONFIRMED" | "NEEDS_PRODUCTION_ADJUST";
        resolutionAction: "APPLIED" | "ORDER_CANCELLED" | "REJECTED" | "PRODUCTION_ADJUSTED" | null;
        resolutionReason: string;
      }) =>
        tx.orderIntakeQueueItem.update({
          where: { id: q.id },
          data: {
            ...data,
            linkedCustomerOrderId: orderId,
            ...(data.status === "CHANGE_CONFIRMED" ? { resolvedBy: input.actor, resolvedAt: new Date() } : {}),
          },
          include: {
            document: { select: { id: true, fileName: true, sha256: true, sizeBytes: true } },
            linkedCustomerOrder: { select: { id: true, orderNo: true, status: true, productionOrderId: true } },
            linkedProductionOrder: { select: { id: true, orderNo: true } },
          },
        });
      const fullReason = isAdjusting && q.resolutionReason ? `${q.resolutionReason} → ${reason}` : reason;

      if (input.action === "REJECT" || input.action === "PRODUCTION_ADJUSTED") {
        return saveQueue({
          status: "CHANGE_CONFIRMED",
          resolutionAction: input.action === "REJECT" ? "REJECTED" : "PRODUCTION_ADJUSTED",
          resolutionReason: fullReason,
        });
      }

      // 적용할 값이 있는지는 주문 상태와 관계없이 먼저 확인한다.
      const incoming = (q.parsedSnapshot as ParsedOrderSnapshot | null) ?? null;
      let plan: OrderChangePlan | null = null;
      if (input.action === "APPLY") {
        if (!incoming) {
          throw new OrderIntakeError(
            "NO_CHANGE_VALUES",
            "본문 요청에는 자동으로 적용할 수량·납기 값이 없습니다. 수정된 발주서 PDF를 받아 처리하거나, 취소 또는 기각을 선택하세요.",
            400
          );
        }
        const blockers = orderChangeBlockers(incoming, q.spfDkimStatus);
        if (!parseIsoDateStrict(incoming.dueDate) && blockers.length === 0) blockers.push("납기일 형식 오류");
        if (blockers.length > 0) {
          throw new OrderIntakeError(
            "CHANGE_NOT_APPLICABLE",
            `이 발주서는 그대로 적용할 수 없습니다(${blockers.join(", ")}). 고객에게 확인해 수정된 발주서를 받으세요.`,
            400,
            { blockers }
          );
        }
        if (incoming.ocrUsed && !input.confirmOriginalVerified) {
          throw new OrderIntakeError("ORIGINAL_CHECK_REQUIRED", "스캔 발주서입니다. 원본 PDF와 대조한 뒤 확인란을 선택하세요.", 400);
        }
        const baseline = await loadBaselineSnapshot(tx, order);
        if (baseline.appliedReceivedAt && baseline.appliedReceivedAt > q.receivedAt) {
          throw new OrderIntakeError("STALE_CHANGE", "더 나중에 받은 변경이 이미 적용되어 있습니다. 이 요청은 기각하세요.", 409);
        }
        plan = planOrderChange(incoming, baseline.snapshot, {
          dueDate: order.dueDate.toISOString().slice(0, 10),
          deliveryLocation: order.deliveryLocation,
          lines: order.lines,
        });
      }

      if (order.status === "CONVERTED" || order.productionOrderId) {
        return saveQueue({
          status: "NEEDS_PRODUCTION_ADJUST",
          resolutionAction: null,
          resolutionReason: `[${ACTION_LABELS[input.action]} 요청 · ${input.actor}] ${reason}`,
        });
      }

      const logs: Array<{ lineNo: number | null; field: string; beforeValue: string | null; afterValue: string | null }> = [];
      if (input.action === "CANCEL_ORDER") {
        if (order.status !== "CANCELLED") {
          logs.push({ lineNo: null, field: "status", beforeValue: order.status, afterValue: "CANCELLED" });
          await tx.customerOrder.update({ where: { id: orderId }, data: { status: "CANCELLED" } });
        }
      } else if (plan) {
        if (order.status !== "RECEIVED") {
          logs.push({ lineNo: null, field: "status", beforeValue: order.status, afterValue: "RECEIVED" });
        }
        logs.push(...plan.logs);
        // 품목만 바뀌어도 주문 행을 갱신한다. 잠금을 기다리던 전환(SERIALIZABLE)이 옛 품목을 읽지 않고 충돌로 끝나게 한다.
        await tx.customerOrder.update({
          where: { id: orderId },
          data: {
            status: "RECEIVED",
            dueDate: parseIsoDateStrict(plan.dueDate)!,
            deliveryLocation: plan.deliveryLocation,
            ...(plan.dueDate !== order.dueDate.toISOString().slice(0, 10) ? { dueDateRaw: incoming?.dueDateRaw ?? null } : {}),
          },
        });
        if (plan.removedLineNos.length > 0) {
          await tx.customerOrderLine.deleteMany({ where: { customerOrderId: orderId, lineNo: { in: plan.removedLineNos } } });
        }
        const idByLineNo = new Map(order.lines.map((l) => [l.lineNo, l.id]));
        for (const { lineNo, ...values } of plan.lines) {
          const id = idByLineNo.get(lineNo);
          const data = {
            rawName: values.rawName,
            spec: values.spec,
            pcsQty: values.pcsQty,
            eaQty: values.eaQty,
            ctQty: values.ctQty,
            needsQtyReview: values.needsQtyReview,
            qtyWarning: values.qtyWarning,
            finishedItemCode: values.finishedItemCode,
            matched: values.matched,
            matchReason: values.matchReason,
          };
          if (id) await tx.customerOrderLine.update({ where: { id }, data });
          else await tx.customerOrderLine.create({ data: { customerOrderId: orderId, lineNo, ...data } });
        }
      }
      if (logs.length > 0) {
        await tx.customerOrderEditLog.createMany({
          data: logs.map((l) => ({ ...l, customerOrderId: orderId, reason: `${ACTION_LABELS[input.action]}: ${reason}`, editedBy: input.actor })),
        });
      }
      return saveQueue({
        status: "CHANGE_CONFIRMED",
        resolutionAction: input.action === "APPLY" ? "APPLIED" : "ORDER_CANCELLED",
        resolutionReason: reason,
      });
    },
    { timeout: 15_000 }
  );
}
