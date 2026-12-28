import { NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { requireSessionUser } from "@/lib/require-session";
import { listOverdueUnrepliedOrders } from "@/modules/procurement";

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const referenceDate = request.nextUrl.searchParams.get("referenceDate") ?? undefined;
  const thresholdRaw = request.nextUrl.searchParams.get("thresholdDays");
  const thresholdDays = thresholdRaw ? Math.max(1, Number(thresholdRaw) || 14) : 14;

  const overdue = await listOverdueUnrepliedOrders(referenceDate, thresholdDays);
  return jsonResponse({
    referenceDate: referenceDate ?? new Date().toISOString().slice(0, 10),
    thresholdDays,
    overdue,
  });
}
