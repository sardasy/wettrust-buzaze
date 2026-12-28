import { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonResponse } from "@/lib/json";
import { zodIsoDate, zodOptionalIsoDate } from "@/lib/date-validation";
import { createPurchaseOrder, listPurchaseOrders } from "@/modules/procurement";
import { requireSessionUser } from "@/lib/require-session";

const createOrderSchema = z.object({
  poNumber: z.string().min(1),
  vendorId: z.string().min(1),
  orderDate: zodIsoDate,
  requestedDeliveryDate: zodOptionalIsoDate,
  deliveryLocation: z.string().optional().nullable(),
  note: z.string().optional().nullable(),
  lines: z
    .array(
      z.object({
        lineCode: z.string().trim().min(1),
        itemId: z.string().optional().nullable(),
        itemName: z.string().min(1),
        spec: z.string().optional().nullable(),
        unit: z.string().optional(),
        orderQty: z.number().positive(),
        unitPrice: z.number().min(0),
        taxType: z.enum(["TAXABLE", "ZERO_RATED", "EXEMPT"]).optional(),
        paymentType: z.enum(["PAID", "FREE"]).optional(),
        deliveryLocation: z.string().trim().min(1, "납품처는 필수입니다."),
        isConsigned: z.boolean(),
        note: z.string().optional().nullable(),
      })
    )
    .min(1),
});

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const orders = await listPurchaseOrders();
  return jsonResponse({ orders });
}

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const body = await request.json();
    const parsed = createOrderSchema.parse(body);
    const lineCodes = new Set<string>();
    for (const line of parsed.lines) {
      if (lineCodes.has(line.lineCode)) {
        return jsonResponse({ code: "DUPLICATE_LINE_CODE", error: `발주 라인코드가 중복되었습니다: ${line.lineCode}` }, 409);
      }
      lineCodes.add(line.lineCode);
    }
    const order = await createPurchaseOrder(parsed);
    return jsonResponse({ order }, 201);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const target = err.meta?.target;
      if (Array.isArray(target) && target.includes("lineCode")) {
        return jsonResponse({ code: "DUPLICATE_LINE_CODE", error: "이미 등록된 발주 라인코드입니다." }, 409);
      }
      return jsonResponse({ code: "DUPLICATE_PURCHASE_ORDER", error: "이미 등록된 발주번호입니다." }, 409);
    }
    const message = err instanceof z.ZodError
      ? err.issues.map((issue) => `${issue.path.join(".")} - ${issue.message}`).join(", ")
      : "발주를 등록하지 못했습니다.";
    if (!(err instanceof z.ZodError)) console.error("[purchase-order-create]", err);
    return jsonResponse({ error: message }, 400);
  }
}
