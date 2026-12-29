import type { Prisma } from "@prisma/client";
import { NEED_DATE_OFFSET_DAYS } from "@/modules/m7/mrp";
import { QUEUE_STATUS_LABELS } from "@/modules/m7/order-intake";
import { parseIsoDateStrict } from "@/modules/m7/order-intake/infra/service";
import { PrismaOpenPurchasePort } from "@/modules/m7/planning-app/infra/open-purchases-prisma";
import { getM7, requireM7User, toM7Response, withM7Transaction } from "@/modules/m7/planning-app/infra/runtime";
import { addDays, kstDate } from "@/modules/m7/shared/time";

const fail = (status: number, code: string, message: string) => Response.json({ code, message }, { status });
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * 접수한 주문의 납기일·납품처를 고칩니다(ADR-007).
 * 이미 전환한 주문의 납기를 바꾸면 생산발주 납기와 MRP까지 한 트랜잭션으로 맞춥니다.
 */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  try {
    const { id } = await context.params;
    const body = (await req.json()) as { dueDate?: string; deliveryLocation?: string | null; reason?: string };
    const reason = String(body.reason ?? "").trim();
    if (!reason) return fail(400, "REASON_REQUIRED", "수정 사유를 입력하세요.");
    const dueDate = body.dueDate === undefined ? undefined : String(body.dueDate).trim();
    if (dueDate !== undefined && !parseIsoDateStrict(dueDate)) return fail(400, "INVALID_DATE", "납기일을 YYYY-MM-DD 형식으로 입력하세요.");

    return await withM7Transaction(async (tx) => {
      // 전환·변경 적용과 같은 행을 잠가 항상 순서대로 실행합니다.
      await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${id} FOR UPDATE`;
      const order = await tx.customerOrder.findUnique({
        where: { id },
        include: { productionOrder: { include: { lines: { include: { snapshots: { where: { status: "ACTIVE" }, include: { lines: true } } } } } } },
      });
      if (!order) return fail(404, "NOT_FOUND", "주문을 찾을 수 없습니다.");
      if (order.status === "CANCELLED") return fail(409, "ORDER_CANCELLED", "취소된 주문은 수정할 수 없습니다.");

      // NEEDS_PRODUCTION_ADJUST는 납기 조정으로 처리하는 요청이라 막지 않습니다.
      const pending = await tx.orderIntakeQueueItem.findFirst({
        where: { linkedCustomerOrderId: id, status: { in: ["NEEDS_CHANGE_CONFIRM", "NEEDS_BODY_REVIEW"] } }, select: { status: true },
      });
      if (pending) {
        return fail(409, "PENDING_ORDER_CHANGE", `처리하지 않은 고객 요청(${QUEUE_STATUS_LABELS[pending.status]})이 있습니다. 접수 대기 큐에서 먼저 처리하세요.`);
      }

      const production = order.productionOrder;
      const openLines = (production?.lines ?? []).filter((l) => l.status === "DRAFT" || l.status === "CONFIRMED" || l.status === "IN_PRODUCTION");
      const nextLocation = body.deliveryLocation === undefined ? order.deliveryLocation : String(body.deliveryLocation ?? "").trim() || null;
      const locationChanged = nextLocation !== (order.deliveryLocation?.trim() || null);
      const nextDue = dueDate ?? isoDay(order.dueDate);
      const dueChanged = dueDate !== undefined && (nextDue !== isoDay(order.dueDate) || openLines.some((l) => isoDay(l.dueDate) !== nextDue));
      if (!dueChanged && !locationChanged) return fail(400, "NO_CHANGE", "바뀐 내용이 없습니다.");
      if (dueChanged && nextDue < kstDate(new Date())) return fail(400, "DUE_DATE_PAST", "납기일은 오늘이거나 그 뒤여야 합니다.");
      if (dueChanged && production && openLines.length === 0) {
        return fail(409, "PRODUCTION_FINISHED", "생산이 모두 끝난 주문이라 납기를 바꿀 수 없습니다.");
      }

      const logs: Prisma.CustomerOrderEditLogCreateManyInput[] = [];
      const log = (field: string, beforeValue: string | null, afterValue: string | null) =>
        logs.push({ customerOrderId: id, field, beforeValue, afterValue, reason, editedBy: user });
      if (dueChanged) log("dueDate", isoDay(order.dueDate), nextDue);
      if (locationChanged) log("deliveryLocation", order.deliveryLocation, nextLocation);
      const due = parseIsoDateStrict(nextDue)!;
      await tx.customerOrder.update({
        where: { id },
        data: { deliveryLocation: nextLocation, ...(dueChanged ? { dueDate: due, dueDateRaw: null } : {}) },
      });
      await tx.customerOrderEditLog.createMany({ data: logs });

      const result = {
        id, dueDate: nextDue, deliveryLocation: nextLocation,
        updatedLineCount: 0, skippedLineCount: 0, needDate: null as string | null, mrpRunId: null as string | null,
        latePurchases: [] as Awaited<ReturnType<PrismaOpenPurchasePort["listLate"]>>,
      };
      if (dueChanged && production) {
        await tx.productionOrderLine.updateMany({ where: { id: { in: openLines.map((l) => l.id) } }, data: { dueDate: due } });
        const materials = openLines.flatMap((l) => l.snapshots).flatMap((s) => s.lines)
          .filter((l) => l.tracked && l.procurementType === "WT_CONSIGNED").map((l) => l.materialItemId);
        result.updatedLineCount = openLines.length;
        result.skippedLineCount = production.lines.length - openLines.length;
        result.needDate = addDays(nextDue, -NEED_DATE_OFFSET_DAYS);
        result.mrpRunId = (await getM7({ tx }).planning.runMrp(user)).id;
        result.latePurchases = await new PrismaOpenPurchasePort(tx).listLate(production.manufacturerId, new Set(materials), result.needDate);
      }
      return Response.json(result);
    });
  } catch (e) {
    return toM7Response(e);
  }
}
