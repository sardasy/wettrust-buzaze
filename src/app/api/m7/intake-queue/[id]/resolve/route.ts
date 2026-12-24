import { NextResponse } from "next/server";
import { OrderIntakeError, resolveQueueItem } from "@/modules/m7/order-intake/infra/service";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const body = (await req.json()) as {
      targetStatus?: "DUPLICATE_LINKED" | "CHANGE_CONFIRMED" | "EXCLUDED";
      reason?: string;
      linkedCustomerOrderId?: string | null;
      linkedProductionOrderId?: string | null;
    };

    if (
      body.targetStatus !== "DUPLICATE_LINKED" &&
      body.targetStatus !== "CHANGE_CONFIRMED" &&
      body.targetStatus !== "EXCLUDED"
    ) {
      return NextResponse.json(
        { code: "INVALID_STATUS", message: "targetStatus는 DUPLICATE_LINKED, CHANGE_CONFIRMED, EXCLUDED 중 하나여야 합니다." },
        { status: 400 }
      );
    }

    const updated = await resolveQueueItem({
      queueItemId: id,
      targetStatus: body.targetStatus,
      reason: body.reason ?? "",
      linkedCustomerOrderId: body.linkedCustomerOrderId,
      linkedProductionOrderId: body.linkedProductionOrderId,
      actor: user,
    });

    return NextResponse.json({ queueItem: updated });
  } catch (e) {
    if (e instanceof OrderIntakeError) {
      return NextResponse.json({ code: e.code, message: e.message, details: e.details }, { status: e.status });
    }
    return toM7Response(e);
  }
}
