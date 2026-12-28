import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonResponse } from "@/lib/json";
import {
  generateClosingConfirmation,
  listClosingConfirmations,
  markConfirmationSent,
  reviseClosingConfirmation,
  submitConfirmationReply,
} from "@/modules/procurement";
import { requireSessionUser } from "@/lib/require-session";

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("generate"),
    yearMonth: z.string().regex(/^\d{4}-\d{2}$/),
    vendorId: z.string().min(1),
  }),
  z.object({
    action: z.literal("send"),
    confirmationId: z.string().min(1),
  }),
  z.object({
    action: z.literal("reply"),
    confirmationId: z.string().min(1),
    replyDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    lines: z
      .array(
        z.object({
          poLineId: z.string().optional().nullable(),
          itemName: z.string().min(1),
          spec: z.string().optional().nullable(),
          unit: z.string().optional(),
          repliedQty: z.number().positive(),
          unitPrice: z.number().min(0),
          taxType: z.enum(["TAXABLE", "ZERO_RATED", "EXEMPT"]).optional(),
          paymentType: z.enum(["PAID", "FREE"]).optional(),
        })
      )
      .min(1),
  }),
  z.object({
    action: z.literal("revise"),
    confirmationId: z.string().min(1),
    revisionReason: z.string().min(1),
  }),
]);

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const yearMonth = request.nextUrl.searchParams.get("yearMonth") ?? undefined;
  const confirmations = await listClosingConfirmations(yearMonth);
  return jsonResponse({ confirmations });
}

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const body = await request.json();
    const parsed = actionSchema.parse(body);

    if (parsed.action === "generate") {
      const confirmation = await generateClosingConfirmation({
        yearMonth: parsed.yearMonth,
        vendorId: parsed.vendorId,
      });
      return jsonResponse({ confirmation }, 201);
    }
    if (parsed.action === "send") {
      const confirmation = await markConfirmationSent(parsed.confirmationId);
      return jsonResponse({ confirmation });
    }
    if (parsed.action === "reply") {
      const result = await submitConfirmationReply({
        confirmationId: parsed.confirmationId,
        replyDate: parsed.replyDate,
        lines: parsed.lines,
      });
      return jsonResponse(result);
    }
    const confirmation = await reviseClosingConfirmation({
      confirmationId: parsed.confirmationId,
      revisionReason: parsed.revisionReason,
    });
    return jsonResponse({ confirmation }, 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : "마감확인서 처리 오류";
    const code =
      err instanceof Error && "code" in err
        ? String((err as { code: unknown }).code)
        : undefined;
    return jsonResponse({ error: message, code }, 400);
  }
}
