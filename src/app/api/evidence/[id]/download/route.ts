import { NextRequest, NextResponse } from "next/server";
import { jsonResponse } from "@/lib/json";
import { requireSessionUser } from "@/lib/require-session";
import { EvidenceError, readClosingEvidenceBytes } from "@/modules/evidence";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const { evidence, bytes } = await readClosingEvidenceBytes(id);
    const encoded = encodeURIComponent(evidence.originalFileName);
    return new NextResponse(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": evidence.mimeType,
        "Content-Disposition": `inline; filename*=UTF-8''${encoded}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof EvidenceError) {
      return jsonResponse({ code: err.code, error: err.message }, err.status);
    }
    return jsonResponse({ error: "증빙 파일 조회 실패" }, 400);
  }
}
