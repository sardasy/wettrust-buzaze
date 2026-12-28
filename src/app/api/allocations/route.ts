import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonResponse } from "@/lib/json";
import {
  AllocationOverLimitError,
  AllocationPeriodLockedError,
  decideAllocation,
  executeMonthlyAllocation,
  getMonthlyConfirmedAllocationTotals,
  listAllocations,
} from "@/modules/allocation";
import { requireSessionUser } from "@/lib/require-session";

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("run"),
    yearMonth: z.string().regex(/^\d{4}-\d{2}$/),
  }),
  z.object({
    action: z.literal("decide"),
    allocationId: z.string().min(1),
    decision: z.enum(["CONFIRM", "REJECT"]),
    poLineId: z.string().optional().nullable(),
    closeRemainingShortage: z.boolean().optional(),
    remainingAction: z.enum(["CLOSE", "KEEP"]).optional().nullable(),
    paymentTypeDecision: z.enum(["FREE", "PAID"]).optional().nullable(),
    overrideReason: z.string().optional().nullable(),
  }),
]);

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const yearMonth = request.nextUrl.searchParams.get("yearMonth") ?? "2026-11";
  const [allocations, confirmedVendorTotals] = await Promise.all([
    listAllocations(yearMonth),
    getMonthlyConfirmedAllocationTotals(yearMonth),
  ]);
  return jsonResponse({ yearMonth, allocations, confirmedVendorTotals });
}

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const body = await request.json();
    const parsed = actionSchema.parse(body);

    if (parsed.action === "run") {
      const summary = await executeMonthlyAllocation(parsed.yearMonth);
      return jsonResponse({ summary });
    }

    const updated = await decideAllocation({
      allocationId: parsed.allocationId,
      action: parsed.decision,
      poLineId: parsed.poLineId,
      closeRemainingShortage: parsed.closeRemainingShortage,
      remainingAction: parsed.remainingAction,
      paymentTypeDecision: parsed.paymentTypeDecision,
      decidedBy: user,
      overrideReason: parsed.overrideReason,
    });
    return jsonResponse({ allocation: updated });
  } catch (err) {
    if (err instanceof AllocationOverLimitError) {
      return jsonResponse(
        {
          code: err.code,
          error: err.message,
          remainingQty: err.remainingQty,
          requestedQty: err.requestedQty,
        },
        409
      );
    }
    if (err instanceof AllocationPeriodLockedError) {
      return jsonResponse({ code: err.code, error: err.message }, 409);
    }
    const message = err instanceof Error ? err.message : "배분 원장 처리 오류";
    return jsonResponse({ error: message }, 400);
  }
}
