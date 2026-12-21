import { NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { ingestHometaxPurchaseExcel } from "@/modules/closing";
import { requireSessionUser } from "@/lib/require-session";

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
      return jsonResponse({ error: "홈택스 매입 엑셀 파일을 첨부해 주세요." }, 400);
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const result = await ingestHometaxPurchaseExcel({
      periodId: id,
      fileName: file.name,
      buffer,
    });

    return jsonResponse({ ok: true, ...result });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "홈택스 매입 엑셀 업로드 실패";
    return jsonResponse({ error: message }, 400);
  }
}
