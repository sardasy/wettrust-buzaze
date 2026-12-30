import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonResponse } from "@/lib/json";
import { generatePeriodErpDraft } from "@/modules/closing";
import { requireSessionUser } from "@/lib/require-session";
import { toClosingErrorResponse } from "@/app/api/closing/error-response";

const requestSchema = z.object({
  prevDraftRef: z.string().optional(),
  defaultPaymentDate: z.string().optional(),
  paymentOverrides: z
    .array(
      z.object({
        vendorName: z.string().min(1),
        paymentDate: z.string().optional(),
        payAmount: z.number().min(0).optional(),
        excluded: z.boolean().optional(),
      })
    )
    .optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const parsed = requestSchema.parse(body);

    const result = await generatePeriodErpDraft({
      periodId: id,
      prevDraftRef: parsed.prevDraftRef,
      defaultPaymentDate: parsed.defaultPaymentDate,
      paymentOverrides: parsed.paymentOverrides?.map((o) => ({
        vendorName: o.vendorName,
        paymentDate: o.paymentDate,
        payAmount:
          o.payAmount !== undefined ? BigInt(Math.round(o.payAmount)) : undefined,
        excluded: o.excluded,
      })),
    });

    return jsonResponse(result);
  } catch (err) {
    return toClosingErrorResponse(err, "ERP 기안자료 생성 오류");
  }
}
