import { NextResponse } from "next/server";
import {
  acceptQueueItem,
  OrderIntakeError,
  type AcceptQueueOverrides,
} from "@/modules/m7/order-intake/infra/service";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    let overrides: AcceptQueueOverrides | undefined;
    try {
      const text = await req.text();
      if (text.trim()) overrides = JSON.parse(text) as AcceptQueueOverrides;
    } catch {
      return NextResponse.json({ code: "INVALID_JSON", message: "요청 본문 JSON 형식이 올바르지 않습니다." }, { status: 400 });
    }

    const result = await acceptQueueItem({
      queueItemId: id,
      overrides,
      actor: user,
    });

    // R-3: Idempotent retry returns 200 + existing order; new order creation returns 201
    return NextResponse.json(result, { status: result.reused ? 200 : 201 });
  } catch (e) {
    if (e instanceof OrderIntakeError) {
      return NextResponse.json({ code: e.code, message: e.message, details: e.details }, { status: e.status });
    }
    return toM7Response(e);
  }
}
