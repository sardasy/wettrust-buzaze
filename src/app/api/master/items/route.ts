import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonResponse } from "@/lib/json";
import { createItem, ItemDuplicateError, listItems } from "@/modules/master";
import { requireSessionUser } from "@/lib/require-session";

const itemSchema = z.object({
  ecountCode: z.string().optional().nullable(),
  name: z.string().min(1, "품목명은 필수입니다."),
  category: z.string().optional(),
  spec: z.string().optional().nullable(),
  unit: z.string().optional(),
  defaultUnitPrice: z.number().optional().nullable(),
  vendorId: z.string().optional().nullable(),
});

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const items = await listItems();
  return jsonResponse({ items });
}

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const body = await request.json();
    const parsed = itemSchema.parse(body);
    const item = await createItem(parsed);
    return jsonResponse({ item }, 201);
  } catch (err) {
    if (err instanceof ItemDuplicateError) {
      return jsonResponse({ code: err.code, error: err.message }, 409);
    }
    const message = err instanceof Error ? err.message : "품목 등록 오류";
    return jsonResponse({ error: message }, 400);
  }
}
