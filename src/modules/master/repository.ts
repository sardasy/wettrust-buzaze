import { prisma } from "@/lib/prisma";
import type { CompanyProfile, Item, TaxType, Vendor } from "@prisma/client";
import {
  formatBizNo,
  normalizeBizNoDigits,
  normalizeVendorName,
} from "./normalizer";

export interface UpsertVendorInput {
  code?: string | null;
  name: string;
  legalName?: string | null;
  businessRegNo: string;
  aliases?: string[];
  taxType?: TaxType;
  bankName?: string | null;
  accountNo?: string | null;
  accountHolder?: string | null;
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

export async function createItem(input: UpsertItemInput): Promise<Item> {
  return prisma.item.create({
    data: {
      ecountCode: input.ecountCode ?? null,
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
