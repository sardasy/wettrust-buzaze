import { NextRequest } from "next/server";
import type { EvidenceDocKind } from "@prisma/client";
import { jsonResponse } from "@/lib/json";
import { requireSessionUser } from "@/lib/require-session";
import {
  deleteClosingEvidence,
  EvidenceError,
  updateClosingEvidenceKind,
} from "@/modules/evidence";

const VALID_KINDS = new Set<EvidenceDocKind>([
  "STATEMENT",
  "USAGE_SUMMARY",
  "SUB_EVIDENCE",
  "LEDGER",
  "TAX_INVOICE",
  "OTHER",
]);

export async function PATCH(
  request: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const { id } = await ctx.params;
    const body = (await request.json().catch(() => ({}))) as { kind?: string };
    const kind = String(body.kind ?? "").trim().toUpperCase() as EvidenceDocKind;
    if (!VALID_KINDS.has(kind)) {
      return jsonResponse({ error: `지원하지 않는 증빙 종류입니다: ${kind}` }, 400);
    }

    const updated = await updateClosingEvidenceKind({ evidenceId: id, kind });
    return jsonResponse({ evidence: updated }, 200);
  } catch (err) {
    if (err instanceof EvidenceError) {
      return jsonResponse({ code: err.code, error: err.message }, err.status);
    }
    const message = err instanceof Error ? err.message : "증빙 종류 변경 실패";
    return jsonResponse({ error: message }, 400);
  }
}

export async function DELETE(
  request: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const { id } = await ctx.params;
    const result = await deleteClosingEvidence({ evidenceId: id });
    return jsonResponse(result, 200);
  } catch (err) {
    if (err instanceof EvidenceError) {
      return jsonResponse({ code: err.code, error: err.message }, err.status);
    }
    const message = err instanceof Error ? err.message : "증빙 삭제 실패";
    return jsonResponse({ error: message }, 400);
  }
}
