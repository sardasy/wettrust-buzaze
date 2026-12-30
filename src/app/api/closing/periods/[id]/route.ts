import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonResponse } from "@/lib/json";
import { requireSessionUser } from "@/lib/require-session";
import { getClosingPeriodDetail, updateClosingPeriodMode } from "@/modules/closing";
import { toClosingErrorResponse } from "@/app/api/closing/error-response";

const patchSchema = z.object({
  reconcileMode: z.enum(["TWO_WAY", "THREE_WAY"]),
});

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const { id } = await context.params;
  const period = await getClosingPeriodDetail(id);
  if (!period) {
    return jsonResponse({ code: "NOT_FOUND", error: "마감 회차를 찾을 수 없습니다." }, 404);
  }
  return jsonResponse({ period });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const body = await request.json();
    const parsed = patchSchema.parse(body);
    const period = await updateClosingPeriodMode(id, parsed.reconcileMode);
    return jsonResponse({ ok: true, period });
  } catch (err) {
    return toClosingErrorResponse(err, "마감 회차 설정 변경 실패");
  }
}
