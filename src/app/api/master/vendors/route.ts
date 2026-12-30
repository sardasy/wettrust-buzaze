import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonResponse } from "@/lib/json";
import { createVendor, listVendors, updateVendor, VendorDuplicateError } from "@/modules/master";
import { requireSessionUser } from "@/lib/require-session";

const vendorSchema = z.object({
  code: z.string().optional().nullable(),
  ecountVendorCode: z.string().optional().nullable(),
  name: z.string().min(1, "업체명은 필수입니다."),
  legalName: z.string().optional().nullable(),
  businessRegNo: z.string().min(10, "사업자등록번호를 입력해 주세요."),
  aliases: z.array(z.string()).optional(),
  taxType: z.enum(["TAXABLE", "ZERO_RATED", "EXEMPT"]).optional(),
  billingBasis: z
    .enum(["DELIVERY", "USAGE", "REBILL", "PASS_THROUGH", "GOODS"])
    .optional(),
  bankName: z.string().optional().nullable(),
  accountNo: z.string().optional().nullable(),
  accountHolder: z.string().optional().nullable(),
  contactPhone: z.string().optional().nullable(),
  contactEmail: z.string().optional().nullable(),
});

export async function GET(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  const vendors = await listVendors();
  return jsonResponse({ vendors });
}

export async function POST(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const body = await request.json();
    const parsed = vendorSchema.parse(body);
    const vendor = await createVendor(parsed);
    return jsonResponse({ vendor }, 201);
  } catch (err) {
    if (err instanceof VendorDuplicateError) {
      return jsonResponse(
        { code: err.code, error: err.message, existingVendor: err.existingVendor },
        409
      );
    }
    const message = err instanceof Error ? err.message : "업체 등록 오류";
    return jsonResponse({ error: message }, 400);
  }
}

const updateVendorSchema = vendorSchema.partial().extend({
  id: z.string().min(1, "업체 ID가 필요합니다."),
});

export async function PATCH(request: NextRequest) {
  const user = requireSessionUser(request);
  if (user instanceof Response) return user;

  try {
    const body = await request.json();
    const { id, ...patch } = updateVendorSchema.parse(body);
    const vendor = await updateVendor(id, patch);
    return jsonResponse({ vendor }, 200);
  } catch (err) {
    if (err instanceof VendorDuplicateError) {
      return jsonResponse(
        { code: err.code, error: err.message, existingVendor: err.existingVendor },
        409
      );
    }
    const message = err instanceof Error ? err.message : "업체 수정 오류";
    return jsonResponse({ error: message }, 400);
  }
}
