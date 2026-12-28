import { NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { requireSessionUser } from "@/lib/require-session";
import {
  ClosingConfirmBlockedError,
  ClosingPeriodLockedError,
  confirmClosingPeriod,
} from "@/modules/closing";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const result = await confirmClosingPeriod(id, user);
    return jsonResponse({ ok: true, ...result });
  } catch (err) {
    if (err instanceof ClosingConfirmBlockedError) {
      return jsonResponse(
        { code: err.code, error: err.message, blockingCount: err.blockingCount },
        409
      );
    }
    if (err instanceof ClosingPeriodLockedError) {
      return jsonResponse({ code: err.code, error: err.message }, 409);
    }
    const message = err instanceof Error ? err.message : "마감 확정 실패";
    return jsonResponse({ error: message }, 400);
  }
}
