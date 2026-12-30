import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonResponse } from "@/lib/json";
import { requireSessionUser } from "@/lib/require-session";
import {
  BillingRequestError,
  issueBillingRequests,
  listVendorBillingOverviews,
} from "@/modules/billing-request";
import { listClosingEvidences } from "@/modules/evidence";

const issueSchema = z.object({
  yearMonth: z.string().regex(/^\d{4}-\d{2}$/),
  vendorIds: z.array(z.string().min(1)).optional(),
  allReady: z.boolean().optional(),
  reason: z.string().optional(),
});

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const yearMonth = request.nextUrl.searchParams.get("yearMonth") ?? "2026-11";
  const [vendors, evidences] = await Promise.all([
    listVendorBillingOverviews(yearMonth),
    listClosingEvidences({ yearMonth }),
  ]);
  return jsonResponse({ yearMonth, vendors, evidences });
}

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const body = await request.json();
    const parsed = issueSchema.parse(body);
    const created = await issueBillingRequests({
      yearMonth: parsed.yearMonth,
      vendorIds: parsed.vendorIds,
      allReady: parsed.allReady,
      reason: parsed.reason,
      actor: user,
    });
    return jsonResponse({ ok: true, requests: created }, 201);
  } catch (err) {
    if (err instanceof BillingRequestError) {
      return jsonResponse({ code: err.code, error: err.message }, err.status);
    }
    const message = err instanceof Error ? err.message : "세금계산서 발행 요청 실패";
    return jsonResponse({ error: message }, 400);
  }
}
