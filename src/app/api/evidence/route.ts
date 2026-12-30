import { NextRequest } from "next/server";
import type { EvidenceDocKind } from "@prisma/client";
import { jsonResponse } from "@/lib/json";
import { requireSessionUser } from "@/lib/require-session";
import {
  EvidenceError,
  EvidenceValidationError,
  listClosingEvidences,
  storeClosingEvidence,
} from "@/modules/evidence";

const VALID_KINDS = new Set<EvidenceDocKind>([
  "STATEMENT",
  "USAGE_SUMMARY",
  "SUB_EVIDENCE",
  "LEDGER",
  "TAX_INVOICE",
  "OTHER",
]);

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const yearMonth = request.nextUrl.searchParams.get("yearMonth") ?? "2026-11";
  const vendorId = request.nextUrl.searchParams.get("vendorId") ?? undefined;
  const evidences = await listClosingEvidences({ yearMonth, vendorId });
  return jsonResponse({ yearMonth, evidences });
}

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const fd = await request.formData();
    const file = fd.get("file");
    const vendorId = String(fd.get("vendorId") ?? "").trim();
    const yearMonth = String(fd.get("yearMonth") ?? "").trim();
    const kindRaw = String(fd.get("kind") ?? "STATEMENT").trim() as EvidenceDocKind;
    const sortOrderRaw = fd.get("sortOrder");

    if (!(file instanceof File)) {
      return jsonResponse({ code: "INVALID_INPUT", error: "증빙 파일을 첨부해 주세요." }, 400);
    }
    if (!vendorId || !/^\d{4}-\d{2}$/.test(yearMonth)) {
      return jsonResponse(
        { code: "INVALID_INPUT", error: "업체(vendorId)와 귀속월(YYYY-MM)이 필요합니다." },
        400
      );
    }
    if (!VALID_KINDS.has(kindRaw)) {
      return jsonResponse(
        { code: "INVALID_KIND", error: `유효하지 않은 증빙 종류입니다: ${kindRaw}` },
        400
      );
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    const evidence = await storeClosingEvidence({
      vendorId,
      yearMonth,
      kind: kindRaw,
      originalFileName: file.name,
      bytes,
      sortOrder: sortOrderRaw ? Number(sortOrderRaw) : undefined,
      uploadedBy: user,
    });

    return jsonResponse({ ok: true, evidence }, 201);
  } catch (err) {
    if (err instanceof EvidenceValidationError || err instanceof EvidenceError) {
      return jsonResponse({ code: err.code, error: err.message }, err.status);
    }
    const message = err instanceof Error ? err.message : "증빙 업로드 오류";
    return jsonResponse({ error: message }, 400);
  }
}
