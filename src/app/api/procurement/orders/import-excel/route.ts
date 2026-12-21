import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonResponse } from "@/lib/json";
import { zodIsoDate, zodOptionalIsoDate } from "@/lib/date-validation";
import {
  commitPurchaseOrderExcelImport,
  previewPurchaseOrderExcelImport,
} from "@/modules/procurement";
import { requireSessionUser } from "@/lib/require-session";

const commitSchema = z.object({
  mode: z.literal("commit"),
  autoCreateMissingVendors: z.boolean().default(false),
  rows: z
    .array(
      z.object({
        orderDate: zodIsoDate,
        requestedDeliveryDate: zodOptionalIsoDate,
        vendorId: z.string().optional().nullable(),
        vendorNameRaw: z.string().min(1),
        itemId: z.string().optional().nullable(),
        itemName: z.string().min(1),
        spec: z.string().optional().nullable(),
        unit: z.string().optional(),
        orderQty: z.number().positive(),
        unitPrice: z.number().min(0),
        taxType: z.enum(["TAXABLE", "ZERO_RATED", "EXEMPT"]).optional(),
        paymentType: z.enum(["PAID", "FREE"]).optional(),
        deliveryLocation: z.string().trim().min(1, "납품처는 필수입니다."),
        isConsigned: z.boolean(),
        sourceSheetName: z.string().optional().nullable(),
        sourceRowNumber: z.number().int().optional().nullable(),
        sourceClosingTag: z.string().optional().nullable(),
        note: z.string().optional().nullable(),
      })
    )
    .min(1),
});

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const contentType = request.headers.get("content-type") ?? "";

    // Mode 1: Multipart Excel file upload -> auto-map & return preview
    if (contentType.includes("multipart/form-data")) {
      const fd = await request.formData();
      const file = fd.get("file");
      if (!(file instanceof File)) {
        return jsonResponse({ error: "부자재 발주 엑셀 파일(.xlsx)을 첨부해 주세요." }, 400);
      }
      const defaultDeliveryLocation =
        typeof fd.get("defaultDeliveryLocation") === "string"
          ? String(fd.get("defaultDeliveryLocation"))
          : undefined;
      const sheetName =
        typeof fd.get("sheetName") === "string" && String(fd.get("sheetName")).trim()
          ? String(fd.get("sheetName")).trim()
          : undefined;

      const buffer = Buffer.from(await file.arrayBuffer());
      const preview = await previewPurchaseOrderExcelImport({
        buffer,
        defaultDeliveryLocation,
        sheetName,
      });
      return jsonResponse({ fileName: file.name, preview });
    }

    // Mode 2: Commit previewed/edited rows into PostgreSQL
    const body = await request.json();
    const parsed = commitSchema.parse(body);
    const result = await commitPurchaseOrderExcelImport({
      rows: parsed.rows,
      autoCreateMissingVendors: parsed.autoCreateMissingVendors,
    });
    return jsonResponse(result, 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : "발주 엑셀 치환 처리 오류";
    return jsonResponse({ error: message }, 400);
  }
}
