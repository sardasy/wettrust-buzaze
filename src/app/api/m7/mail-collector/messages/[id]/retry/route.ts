import { NextResponse } from "next/server";
import { retryFailedMessageAttachments } from "@/modules/m7/order-intake/infra/collector-engine";
import { OrderIntakeError } from "@/modules/m7/order-intake/infra/service";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const result = await retryFailedMessageAttachments({
      messageId: id,
      actor: user,
    });
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof OrderIntakeError) {
      return NextResponse.json({ code: e.code, message: e.message }, { status: e.status });
    }
    return toM7Response(e);
  }
}
