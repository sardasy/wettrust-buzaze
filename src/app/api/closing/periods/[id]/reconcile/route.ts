import { NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { runPeriodReconciliation } from "@/modules/closing";
import { requireSessionUser } from "@/lib/require-session";
import { toClosingErrorResponse } from "@/app/api/closing/error-response";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const summary = await runPeriodReconciliation(id);
    return jsonResponse({ ok: true, summary });
  } catch (err) {
    return toClosingErrorResponse(err, "대사 실행 실패");
  }
}
