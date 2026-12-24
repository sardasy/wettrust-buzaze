import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const doc = await prisma.orderIntakeDocument.findUnique({
      where: { id },
    });
    if (!doc) {
      return NextResponse.json({ code: "NOT_FOUND", message: "원본 문서를 찾을 수 없습니다." }, { status: 404 });
    }

    const encodedName = encodeURIComponent(doc.fileName);
    return new NextResponse(new Uint8Array(doc.contentBytes), {
      status: 200,
      headers: {
        "Content-Type": doc.mimeType || "application/pdf",
        "Content-Length": String(doc.sizeBytes),
        "Content-Disposition": `attachment; filename*=UTF-8''${encodedName}`,
        "X-File-SHA256": doc.sha256,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    return toM7Response(e);
  }
}
