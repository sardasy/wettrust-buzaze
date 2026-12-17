import { PrismaClient } from "@prisma/client";
import {
  formatBizNo,
  normalizeBizNoDigits,
} from "../src/modules/master/normalizer";
import {
  SEED_COMPANY_PROFILE,
  SEED_ITEMS,
  SEED_VENDORS,
} from "./seed-data";

const prisma = new PrismaClient();

async function main() {
  console.log("[seed] Seeding vendors...");
  for (const v of SEED_VENDORS) {
    const digits = normalizeBizNoDigits(v.businessRegNo);
    await prisma.vendor.upsert({
      where: { businessRegNoDigits: digits },
      update: {
        code: v.code,
        ecountVendorCode: v.code,
        name: v.name,
        legalName: v.legalName,
        businessRegNo: formatBizNo(digits),
        aliases: v.aliases,
        taxType: v.taxType,
        billingBasis: v.billingBasis ?? "DELIVERY",
        bankName: v.bankName ?? null,
        accountNo: v.accountNo ?? null,
        accountHolder: v.accountHolder ?? null,
      },
      create: {
        code: v.code,
        ecountVendorCode: v.code,
        name: v.name,
        legalName: v.legalName,
        businessRegNo: formatBizNo(digits),
        businessRegNoDigits: digits,
        aliases: v.aliases,
        taxType: v.taxType,
        billingBasis: v.billingBasis ?? "DELIVERY",
        bankName: v.bankName ?? null,
        accountNo: v.accountNo ?? null,
        accountHolder: v.accountHolder ?? null,
      },
    });
  }

  console.log(`[seed] Upserted ${SEED_VENDORS.length} vendors.`);

  const allVendors = await prisma.vendor.findMany();
  const vendorByName = new Map(allVendors.map((v) => [v.name, v]));

  console.log("[seed] Seeding 48 items...");
  for (const item of SEED_ITEMS) {
    const vendor = vendorByName.get(item.vendorName);
    if (!vendor) {
      throw new Error(`Seed item vendor not found: ${item.vendorName}`);
    }
    await prisma.item.upsert({
      where: {
        vendorId_vendorItemCode: {
          vendorId: vendor.id,
          vendorItemCode: item.vendorItemCode,
        },
      },
      update: {
        ecountItemCode: item.vendorItemCode,
        name: item.name,
        rawNameAliases: item.rawNameAliases,
        category: item.category,
        spec: item.spec ?? null,
        unit: item.unit,
        defaultUnitPrice: item.defaultUnitPrice,
        paymentType: item.paymentType,
        note: item.note ?? null,
      },
      create: {
        vendorId: vendor.id,
        vendorItemCode: item.vendorItemCode,
        ecountItemCode: item.vendorItemCode,
        name: item.name,
        rawNameAliases: item.rawNameAliases,
        category: item.category,
        spec: item.spec ?? null,
        unit: item.unit,
        defaultUnitPrice: item.defaultUnitPrice,
        paymentType: item.paymentType,
        note: item.note ?? null,
      },
    });
  }
  console.log(`[seed] Upserted ${SEED_ITEMS.length} items.`);

  await prisma.companyProfile.upsert({
    where: { code: SEED_COMPANY_PROFILE.code },
    update: {
      legalName: SEED_COMPANY_PROFILE.legalName,
      businessRegNo: SEED_COMPANY_PROFILE.businessRegNo,
      businessRegNoDigits: SEED_COMPANY_PROFILE.businessRegNoDigits,
      ceoName: SEED_COMPANY_PROFILE.ceoName,
      currentAddress: SEED_COMPANY_PROFILE.currentAddress,
      previousAddresses: SEED_COMPANY_PROFILE.previousAddresses,
      legacyAddressKeywords: SEED_COMPANY_PROFILE.legacyAddressKeywords,
      receiverEmail: SEED_COMPANY_PROFILE.receiverEmail,
    },
    create: SEED_COMPANY_PROFILE,
  });
  console.log("[seed] Upserted CompanyProfile (법인기준정보).");

  await prisma.closingPeriod.upsert({
    where: { yearMonth: "2026-11" },
    update: {},
    create: {
      yearMonth: "2026-11",
      title: "2026년 11월 매입 마감",
      status: "DRAFT",
    },
  });

  // Seed ADR-001 unit conversion rule: 메디트리 실리콘오일 1통 = 18kg
  const meditree = vendorByName.get("메디트리");
  if (meditree) {
    await prisma.itemUnitConversion.deleteMany({
      where: { vendorId: meditree.id },
    });
    await prisma.itemUnitConversion.create({
      data: {
        vendorId: meditree.id,
        itemKeyword: null,
        poUnit: "통",
        statementUnit: "kg",
        factor: 18,
      },
    });
  }

  console.log("[seed] Ensured 2026-11 closing period & unit conversions.");
}

main()
  .catch((e) => {
    console.error("[seed] Error:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
