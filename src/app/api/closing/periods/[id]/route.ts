import { NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { requireSessionUser } from "@/lib/require-session";
import { getClosingPeriodDetail } from "@/modules/closing";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const { id } = await context.params;
  const period = await getClosingPeriodDetail(id);
  if (!period) {
    return jsonResponse({ error: "마감 회차를 찾을 수 없습니다." }, 404);
  }
  return jsonResponse({ period });
}
