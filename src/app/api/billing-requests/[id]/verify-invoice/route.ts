import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonResponse } from "@/lib/json";
import { requireSessionUser } from "@/lib/require-session";
import {
  BillingRequestError,
  verifyBillingRequestInvoices,
} from "@/modules/billing-request";

const singleInvoiceSchema = z.object({
  approvalNo: z.string(),
  originalApprovalNo: z.string().optional().nullable(),
  issueDate: z.string().min(1),
  supplyAmount: z.union([z.number(), z.string()]),
  vatAmount: z.union([z.number(), z.string()]),
  supplierBizNo: z.string().min(1),
  buyerAddress: z.string().optional().nullable(),
  evidenceId: z.string().min(1),
});

const bodySchema = z.union([
  z.object({ invoices: z.array(singleInvoiceSchema).min(1) }),
  singleInvoiceSchema,
]);

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const raw = await request.json();
    const parsed = bodySchema.parse(raw);
    const list = "invoices" in parsed ? parsed.invoices : [parsed];

    const updated = await verifyBillingRequestInvoices({
      billingRequestId: id,
      actor: user,
      invoices: list.map((i) => ({
        approvalNo: i.approvalNo,
        originalApprovalNo: i.originalApprovalNo ?? null,
        issueDate: i.issueDate,
        supplyAmount: BigInt(String(i.supplyAmount).replace(/,/g, "")),
        vatAmount: BigInt(String(i.vatAmount).replace(/,/g, "")),
        supplierBizNo: i.supplierBizNo,
        buyerAddress: i.buyerAddress ?? null,
        evidenceId: i.evidenceId,
      })),
    });

    return jsonResponse({ ok: true, request: updated });
  } catch (err) {
    if (err instanceof BillingRequestError) {
      return jsonResponse({ code: err.code, error: err.message }, err.status);
    }
    const message = err instanceof Error ? err.message : "세금계산서 확인 처리 실패";
    return jsonResponse({ error: message }, 400);
  }
}
