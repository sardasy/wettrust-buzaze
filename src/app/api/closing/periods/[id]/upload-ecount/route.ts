import { NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { clearEcountPurchaseLines, ingestEcountPurchaseReport } from "@/modules/closing";
import { requireSessionUser } from "@/lib/require-session";
import { toClosingErrorResponse } from "@/app/api/closing/error-response";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return jsonResponse({ error: "ECOUNT 구매현황 엑셀 파일을 첨부해 주세요." }, 400);
    }

    const asOfRaw = formData.get("asOf");
    const asOf =
      typeof asOfRaw === "string" && asOfRaw ? new Date(asOfRaw) : new Date();
    const buffer = Buffer.from(await file.arrayBuffer());

    const result = await ingestEcountPurchaseReport({
      periodId: id,
      fileName: file.name,
      buffer,
      asOf,
    });

    return jsonResponse({ ok: true, ...result });
  } catch (err) {
    return toClosingErrorResponse(err, "ECOUNT 구매현황 업로드 실패");
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const result = await clearEcountPurchaseLines(id);
    return jsonResponse({ ok: true, ...result });
  } catch (err) {
    return toClosingErrorResponse(err, "ECOUNT 구매현황 제거 실패");
  }
}
