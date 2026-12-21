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
        lineCode: z.string().min(1),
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

export async function GET() {
  const orders = await listPurchaseOrders();
  return jsonResponse({ orders });
}

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const body = await request.json();
    const parsed = createOrderSchema.parse(body);
    const order = await createPurchaseOrder(parsed);
    return jsonResponse({ order }, 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : "발주 등록 오류";
    return jsonResponse({ error: message }, 400);
  }
}
