import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonResponse } from "@/lib/json";
import {
  createOrGetClosingPeriod,
  listClosingPeriods,
} from "@/modules/closing";
import { requireSessionUser } from "@/lib/require-session";

const createPeriodSchema = z.object({
  yearMonth: z
    .string()
    .regex(/^\d{4}-\d{2}$/, "YYYY-MM 형식으로 입력해 주세요."),
  title: z.string().optional(),
});

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const periods = await listClosingPeriods();
  return jsonResponse({ periods });
}

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const body = await request.json();
    const parsed = createPeriodSchema.parse(body);
    const period = await createOrGetClosingPeriod(
      parsed.yearMonth,
      parsed.title
    );
    return jsonResponse({ period }, 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : "마감 회차 생성 오류";
    return jsonResponse({ error: message }, 400);
  }
}
