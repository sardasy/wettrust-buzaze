import { NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { AllocationPeriodLockedError, executeMonthlyAllocation } from "@/modules/allocation";
import {
  ingestStatementExcel,
  listStatementLines,
  StatementPeriodLockedError,
} from "@/modules/statement";
import { requireSessionUser } from "@/lib/require-session";

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const yearMonth = request.nextUrl.searchParams.get("yearMonth") ?? "2026-11";
  const lines = await listStatementLines(yearMonth);
  return jsonResponse({ yearMonth, lines });
}

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const fd = await request.formData();
    const file = fd.get("file");
    const yearMonth = String(fd.get("yearMonth") ?? "2026-11").trim();
    const autoAllocate = String(fd.get("autoAllocate") ?? "true") !== "false";

    if (!(file instanceof File)) {
      return jsonResponse({ error: "거래명세서/마감내역 엑셀 파일(.xlsx)을 첨부해 주세요." }, 400);
    }
    if (!/^\d{4}-\d{2}$/.test(yearMonth)) {
      return jsonResponse({ error: "마감월 형식이 올바르지 않습니다 (YYYY-MM)." }, 400);
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const ingested = await ingestStatementExcel({
      yearMonth,
      fileName: file.name,
      buffer,
    });

    const allocation = autoAllocate
      ? await executeMonthlyAllocation(yearMonth)
      : null;

    return jsonResponse({ ingested, allocation }, 201);
  } catch (err) {
    if (err instanceof StatementPeriodLockedError || err instanceof AllocationPeriodLockedError) {
      return jsonResponse({ code: err.code, error: err.message }, 409);
    }
    const message = err instanceof Error ? err.message : "명세서 업로드 오류";
    return jsonResponse({ error: message }, 400);
  }
}
