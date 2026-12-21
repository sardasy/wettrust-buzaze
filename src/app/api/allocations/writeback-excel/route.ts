import { NextRequest, NextResponse } from "next/server";
import { jsonResponse } from "@/lib/json";
import { exportWritebackPoExcel } from "@/modules/allocation";
import { requireSessionUser } from "@/lib/require-session";

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const fd = await request.formData();
    const file = fd.get("file");
    const yearMonth = String(fd.get("yearMonth") ?? "2026-11").trim();

    if (!(file instanceof File)) {
      return jsonResponse({ error: "원천 누적 발주 엑셀 파일(.xlsx)을 첨부해 주세요." }, 400);
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const result = await exportWritebackPoExcel({
      buffer,
      yearMonth,
    });

    const encoded = encodeURIComponent(result.fileName);
    return new NextResponse(new Uint8Array(result.buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encoded}`,
        "X-Stamped-Row-Count": String(result.stampedRowCount),
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "발주 엑셀 마감태그 역기입 실패";
    return jsonResponse({ error: message }, 400);
  }
}
