import { prisma } from "@/lib/prisma";
import type { BillingBasis, CompanyProfile, Item, TaxType, Vendor } from "@prisma/client";
import {
  formatBizNo,
  normalizeBizNoDigits,
  normalizeVendorName,
} from "./normalizer";

export interface UpsertVendorInput {
  code?: string | null;
  ecountVendorCode?: string | null;
  name: string;
  legalName?: string | null;
  businessRegNo: string;
  aliases?: string[];
  taxType?: TaxType;
  billingBasis?: BillingBasis;
  bankName?: string | null;
  accountNo?: string | null;
  accountHolder?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
}

export interface UpsertItemInput {
  ecountCode?: string | null;
  name: string;
  category?: string;
  spec?: string | null;
  unit?: string;
  defaultUnitPrice?: number | null;
  vendorId?: string | null;
}

export async function getCompanyProfile(): Promise<CompanyProfile | null> {
  return prisma.companyProfile.findUnique({
    where: { code: "DEFAULT" },
  });
}

export async function listVendors(): Promise<Vendor[]> {
  return prisma.vendor.findMany({
    where: { isActive: true },
    orderBy: { name: "asc" },
  });
}

/** 이미 같은 사업자등록번호로 등록된 업체가 있을 때 (PLN-MST-005, 409). */
export class VendorDuplicateError extends Error {
  readonly code = "VENDOR_DUPLICATE";
  constructor(readonly existingVendor: Pick<Vendor, "id" | "name" | "businessRegNo">) {
    super(
      `이미 등록된 사업자등록번호입니다: ${existingVendor.businessRegNo} (${existingVendor.name})`
    );
  }
}

/**
 * 신규 업체 등록. 사업자등록번호(숫자 10자리 정규화)가 이미 있으면 기존 업체를
 * 절대 수정하지 않고 VendorDuplicateError를 던진다. 동시 등록 경합(P2002)도 같은 오류로 바꾼다.
 */
export async function createVendor(input: UpsertVendorInput): Promise<Vendor> {
  const digits = normalizeBizNoDigits(input.businessRegNo);
  if (digits.length !== 10) {
    throw new Error(`유효하지 않은 사업자등록번호입니다: ${input.businessRegNo}`);
  }
  const existing = await prisma.vendor.findUnique({ where: { businessRegNoDigits: digits } });
  if (existing) throw new VendorDuplicateError(existing);

  try {
    return await prisma.vendor.create({
      data: {
        code: input.code ?? null,
        ecountVendorCode: input.ecountVendorCode?.trim() || null,
        name: input.name.trim(),
        legalName: input.legalName ?? null,
        businessRegNo: formatBizNo(digits),
        businessRegNoDigits: digits,
        aliases: input.aliases ?? [],
        taxType: input.taxType ?? "TAXABLE",
        billingBasis: input.billingBasis ?? "DELIVERY",
        bankName: input.bankName ?? null,
        accountNo: input.accountNo ?? null,
        accountHolder: input.accountHolder ?? null,
        contactPhone: input.contactPhone?.trim() || null,
        contactEmail: input.contactEmail?.trim() || null,
      },
    });
  } catch (e) {
    if ((e as { code?: unknown })?.code === "P2002") {
      const winner = await prisma.vendor.findUnique({ where: { businessRegNoDigits: digits } });
      throw new VendorDuplicateError(
        winner ?? { id: "", name: input.name.trim(), businessRegNo: formatBizNo(digits) }
      );
    }
    throw e;
  }
}

export async function updateVendor(
  id: string,
  input: Partial<UpsertVendorInput>
): Promise<Vendor> {
  const existing = await prisma.vendor.findUnique({ where: { id } });
  if (!existing) throw new Error("수정할 협력업체를 찾을 수 없습니다.");

  let nextBizNo = existing.businessRegNo;
  let nextDigits = existing.businessRegNoDigits;
  if (input.businessRegNo !== undefined) {
    const digits = normalizeBizNoDigits(input.businessRegNo);
    if (digits.length !== 10) {
      throw new Error(`유효하지 않은 사업자등록번호입니다: ${input.businessRegNo}`);
    }
    const conflict = await prisma.vendor.findUnique({
      where: { businessRegNoDigits: digits },
    });
    if (conflict && conflict.id !== id) {
      throw new VendorDuplicateError(conflict);
    }
    nextBizNo = formatBizNo(digits);
    nextDigits = digits;
  }

  return prisma.vendor.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.legalName !== undefined ? { legalName: input.legalName?.trim() || null } : {}),
      businessRegNo: nextBizNo,
      businessRegNoDigits: nextDigits,
      ...(input.ecountVendorCode !== undefined
        ? { ecountVendorCode: input.ecountVendorCode?.trim() || null }
        : {}),
      ...(input.taxType !== undefined ? { taxType: input.taxType } : {}),
      ...(input.billingBasis !== undefined ? { billingBasis: input.billingBasis } : {}),
      ...(input.contactPhone !== undefined
        ? { contactPhone: input.contactPhone?.trim() || null }
        : {}),
      ...(input.contactEmail !== undefined
        ? { contactEmail: input.contactEmail?.trim() || null }
        : {}),
    },
  });
}

export async function upsertVendor(input: UpsertVendorInput): Promise<Vendor> {
  const digits = normalizeBizNoDigits(input.businessRegNo);
  if (digits.length !== 10) {
    throw new Error(`유효하지 않은 사업자등록번호입니다: ${input.businessRegNo}`);
  }
  const formatted = formatBizNo(digits);

  return prisma.vendor.upsert({
    where: { businessRegNoDigits: digits },
    update: {
      code: input.code ?? undefined,
      name: input.name.trim(),
      legalName: input.legalName ?? undefined,
      businessRegNo: formatted,
      aliases: input.aliases ?? undefined,
      taxType: input.taxType ?? undefined,
      bankName: input.bankName ?? undefined,
      accountNo: input.accountNo ?? undefined,
      accountHolder: input.accountHolder ?? undefined,
    },
    create: {
      code: input.code ?? null,
      name: input.name.trim(),
      legalName: input.legalName ?? null,
      businessRegNo: formatted,
      businessRegNoDigits: digits,
      aliases: input.aliases ?? [],
      taxType: input.taxType ?? "TAXABLE",
      bankName: input.bankName ?? null,
      accountNo: input.accountNo ?? null,
      accountHolder: input.accountHolder ?? null,
    },
  });
}

export async function listItems(): Promise<(Item & { vendor: Vendor | null })[]> {
  return prisma.item.findMany({
    where: { isActive: true },
    include: { vendor: true },
    orderBy: [{ vendor: { name: "asc" } }, { name: "asc" }],
  });
}

export class ItemDuplicateError extends Error {
  readonly code = "ITEM_DUPLICATE";
  constructor(readonly ecountCode: string, readonly existingName?: string) {
    super(
      existingName
        ? `이미 등록된 품목코드입니다: ${ecountCode} (${existingName})`
        : `이미 등록된 품목코드입니다: ${ecountCode}`
    );
  }
}

export async function createItem(input: UpsertItemInput): Promise<Item> {
  const code = input.ecountCode?.trim() || null;
  if (code) {
    const existing = await prisma.item.findUnique({
      where: { ecountCode: code },
      select: { id: true, name: true },
    });
    if (existing) throw new ItemDuplicateError(code, existing.name);
  }

  try {
    return await prisma.item.create({
      data: {
        ecountCode: code,
        name: input.name.trim(),
        category: input.category?.trim() || "부자재",
        spec: input.spec ?? null,
        unit: input.unit?.trim() || "ea",
        defaultUnitPrice:
          input.defaultUnitPrice !== undefined && input.defaultUnitPrice !== null
            ? input.defaultUnitPrice
            : null,
        vendorId: input.vendorId ?? null,
      },
    });
  } catch (e) {
    if ((e as { code?: unknown })?.code === "P2002" && code) {
      throw new ItemDuplicateError(code);
    }
    throw e;
  }
}

export interface VendorMatcher {
  match(params: {
    businessRegNo?: string | null;
    vendorName?: string | null;
  }): Vendor | null;
}

export function createVendorMatcher(vendors: Vendor[]): VendorMatcher {
  const byBizDigits = new Map<string, Vendor>();
  const byNormalizedName = new Map<string, Vendor>();

  for (const v of vendors) {
    if (v.businessRegNoDigits) {
      byBizDigits.set(v.businessRegNoDigits, v);
    }
    const normName = normalizeVendorName(v.name);
    if (normName) byNormalizedName.set(normName, v);
    if (v.legalName) {
      const normLegal = normalizeVendorName(v.legalName);
      if (normLegal) byNormalizedName.set(normLegal, v);
    }
    for (const alias of v.aliases) {
      const normAlias = normalizeVendorName(alias);
      if (normAlias) byNormalizedName.set(normAlias, v);
    }
  }

  return {
    match({ businessRegNo, vendorName }) {
      const digits = normalizeBizNoDigits(businessRegNo);
      if (digits && byBizDigits.has(digits)) {
        return byBizDigits.get(digits)!;
      }
      const norm = normalizeVendorName(vendorName);
      if (norm && byNormalizedName.has(norm)) {
        return byNormalizedName.get(norm)!;
      }
      return null;
    },
  };
}
