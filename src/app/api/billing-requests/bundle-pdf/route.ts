import { NextRequest, NextResponse } from "next/server";
import { jsonResponse } from "@/lib/json";
import { requireSessionUser } from "@/lib/require-session";
import {
  BillingRequestError,
  buildMonthlyBillingBundlePdf,
} from "@/modules/billing-request";

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const yearMonth = (request.nextUrl.searchParams.get("yearMonth") ?? "").trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(yearMonth)) {
      return jsonResponse({ error: "귀속월(YYYY-MM)을 먼저 선택해 주세요." }, 400);
    }
    const preview = request.nextUrl.searchParams.get("preview") === "true";

    const built = await buildMonthlyBillingBundlePdf({ yearMonth, preview });
    const suffix = built.hasPreviewCover ? "_미완료미리보기" : "_확정증빙묶음";
    const fileName = `${yearMonth}_부자재마감${suffix}.pdf`;

    return new NextResponse(new Uint8Array(built.pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        "X-Bundle-Page-Count": String(built.totalPageCount),
        "X-Bundle-Preview": String(built.hasPreviewCover),
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof BillingRequestError) {
      return jsonResponse({ code: err.code, error: err.message }, err.status);
    }
    const message = err instanceof Error ? err.message : "증빙 묶음 PDF 생성 실패";
    return jsonResponse({ error: message }, 400);
  }
}
