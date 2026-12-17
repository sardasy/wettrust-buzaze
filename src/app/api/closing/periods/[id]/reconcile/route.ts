import { NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { runPeriodReconciliation } from "@/modules/closing";

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const summary = await runPeriodReconciliation(id);
    return jsonResponse({ ok: true, summary });
  } catch (err) {
    const message = err instanceof Error ? err.message : "3자 대사 실행 실패";
    return jsonResponse({ error: message }, 400);
  }
}
