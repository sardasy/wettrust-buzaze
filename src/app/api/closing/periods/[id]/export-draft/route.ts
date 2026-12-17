import { NextRequest, NextResponse } from "next/server";
import { exportPeriodDraftExcel } from "@/modules/closing";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const { fileName, buffer } = await exportPeriodDraftExcel(id);
    const encoded = encodeURIComponent(fileName);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encoded}`,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "기안용 엑셀 생성 실패";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
