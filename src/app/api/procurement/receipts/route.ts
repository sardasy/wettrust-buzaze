import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonResponse } from "@/lib/json";
import { zodIsoDate } from "@/lib/date-validation";
import {
  listExceptionReceipts,
  listReceipts,
  recordExceptionReceipt,
  recordReceipt,
  recordReturn,
} from "@/modules/procurement";
import { requireSessionUser } from "@/lib/require-session";

const exceptionSchema = z.object({
  mode: z.literal("exception"),
  receiptCode: z.string().optional(),
  poLineId: z.string().min(1),
  receiptDate: zodIsoDate,
  exceptionType: z.enum(["SHORTAGE", "DEFECT", "RETURN"]),
  quantity: z.number().positive(),
  reason: z.string().trim().min(1, "예외 사유는 필수입니다."),
  evidenceRef: z.string().trim().min(1, "제조소 연락 근거는 필수입니다."),
  note: z.string().optional().nullable(),
});

const legacyReceiptSchema = z.object({
  mode: z.literal("manual").optional(),
  receiptCode: z.string().min(1),
  poLineId: z.string().min(1),
  receiptDate: zodIsoDate,
  arrivedDate: zodIsoDate.optional().nullable(),
  type: z.enum(["RECEIPT", "RETURN"]).default("RECEIPT"),
  quantity: z.number().positive(),
  returnReason: z.string().optional(),
  deliveryLocation: z.string().optional().nullable(),
  note: z.string().optional().nullable(),
});

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const yearMonth = request.nextUrl.searchParams.get("yearMonth") ?? undefined;
  const onlyExceptions = request.nextUrl.searchParams.get("onlyExceptions") === "true";
  const receipts = onlyExceptions
    ? await listExceptionReceipts(yearMonth)
    : await listReceipts(yearMonth);
  return jsonResponse({ receipts });
}

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const body = await request.json();

    if (body?.mode === "exception") {
      const parsed = exceptionSchema.parse(body);
      const record = await recordExceptionReceipt({
        receiptCode: parsed.receiptCode,
        poLineId: parsed.poLineId,
        receiptDate: parsed.receiptDate,
        exceptionType: parsed.exceptionType,
        quantity: parsed.quantity,
        reason: parsed.reason,
        evidenceRef: parsed.evidenceRef,
        note: parsed.note,
      });
      return jsonResponse({ receipt: record }, 201);
    }

    const parsed = legacyReceiptSchema.parse(body);
    const record =
      parsed.type === "RETURN"
        ? await recordReturn({
            receiptCode: parsed.receiptCode,
            poLineId: parsed.poLineId,
            receiptDate: parsed.receiptDate,
            quantity: parsed.quantity,
            returnReason: parsed.returnReason ?? "",
            note: parsed.note,
          })
        : await recordReceipt({
            receiptCode: parsed.receiptCode,
            poLineId: parsed.poLineId,
            receiptDate: parsed.receiptDate,
            arrivedDate: parsed.arrivedDate ?? null,
            quantity: parsed.quantity,
            deliveryLocation: parsed.deliveryLocation,
            note: parsed.note,
            registeredBy: user,
          });

    return jsonResponse({ receipt: record }, 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : "입고·예외 등록 오류";
    const code =
      err instanceof Error && "code" in err
        ? String((err as { code: unknown }).code)
        : undefined;
    return jsonResponse({ error: message, code }, 400);
  }
}
