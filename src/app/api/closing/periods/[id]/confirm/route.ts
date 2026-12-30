import { NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { requireSessionUser } from "@/lib/require-session";
import { confirmClosingPeriod } from "@/modules/closing";
import { toClosingErrorResponse } from "@/app/api/closing/error-response";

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
    return toClosingErrorResponse(err, "마감 확정 실패");
  }
}
