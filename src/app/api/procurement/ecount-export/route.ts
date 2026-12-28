import { NextRequest, NextResponse } from "next/server";
import { jsonResponse } from "@/lib/json";
import {
  confirmEcountSyncFromPurchaseReport,
  exportPurchaseOrdersToEcount,
  exportPurchaseReceiptsToEcount,
  listEcountUploadBatches,
} from "@/modules/procurement";
import { requireSessionUser } from "@/lib/require-session";

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const data = await listEcountUploadBatches();
  return jsonResponse(data);
}

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("multipart/form-data")) {
      const fd = await request.formData();
      const file = fd.get("file");
      if (!(file instanceof File)) {
        return jsonResponse({ error: "ECOUNT 구매현황 엑셀 파일을 첨부해 주세요." }, 400);
      }
      const buffer = Buffer.from(await file.arrayBuffer());
      const res = await confirmEcountSyncFromPurchaseReport({
        buffer,
        reportFileName: file.name,
      });
      return jsonResponse({ ok: true, ...res });
    }

    const body = await request.json();
    const docType = body.docType as "PURCHASE_ORDER" | "PURCHASE_RECEIPT";
    const yearMonth = String(body.yearMonth ?? "2026-11");

    const result =
      docType === "PURCHASE_ORDER"
        ? await exportPurchaseOrdersToEcount({ yearMonth, poIds: body.poIds })
        : await exportPurchaseReceiptsToEcount({ yearMonth, receiptIds: body.receiptIds });

    const encoded = encodeURIComponent(result.fileName);
    return new NextResponse(new Uint8Array(result.buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encoded}`,
        "X-Duplicate-Warnings": encodeURIComponent(
          JSON.stringify(result.duplicateWarnings)
        ),
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "ECOUNT 업로드 파일 생성 실패";
    return jsonResponse({ error: message }, 400);
  }
}
