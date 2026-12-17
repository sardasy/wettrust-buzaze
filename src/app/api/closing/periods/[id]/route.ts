import { NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { getClosingPeriodDetail } from "@/modules/closing";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const period = await getClosingPeriodDetail(id);
  if (!period) {
    return jsonResponse({ error: "마감 회차를 찾을 수 없습니다." }, 404);
  }
  return jsonResponse({ period });
}
