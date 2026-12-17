import { prisma } from "@/lib/prisma";

/**
 * STRICT READ-ONLY PROJECTION MODULE FOR ALLOCATION LEDGER (ADR-001).
 * `src/modules/closing` is allowed to import ONLY this file from `src/modules/allocation`
 * (enforced mechanically by dependency-cruiser).
 *
 * Rule: closing reads ONLY confirmed allocations (status in ["AUTO", "CONFIRMED"]).
 */

export interface ConfirmedAllocationSummaryInput {
  vendorId: string;
  vendorName: string;
  businessRegNo?: string | null;
  taxType: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
  allocatedSupplyAmount: bigint;
  status: "AUTO" | "PROPOSED" | "CONFIRMED" | "REJECTED";
}

export interface ConfirmedVendorAllocationSummary {
  vendorId: string;
  vendorName: string;
  businessRegNo: string | null;
  supplyAmount: bigint;
  vatAmount: bigint;
  totalAmount: bigint;
  confirmedAllocationCount: number;
}

export function summarizeConfirmedAllocationsByVendor(
  rows: ConfirmedAllocationSummaryInput[]
): ConfirmedVendorAllocationSummary[] {
  const byVendor = new Map<string, ConfirmedVendorAllocationSummary>();

  for (const r of rows) {
    if (r.status !== "AUTO" && r.status !== "CONFIRMED") {
      continue;
    }

    const key = r.vendorId || r.vendorName;
    let bucket = byVendor.get(key);
    if (!bucket) {
      bucket = {
        vendorId: r.vendorId,
        vendorName: r.vendorName,
        businessRegNo: r.businessRegNo ?? null,
        supplyAmount: 0n,
        vatAmount: 0n,
        totalAmount: 0n,
        confirmedAllocationCount: 0,
      };
      byVendor.set(key, bucket);
    }

    const vat =
      r.taxType === "TAXABLE"
        ? (r.allocatedSupplyAmount * 10n + 50n) / 100n
        : 0n;
    bucket.supplyAmount += r.allocatedSupplyAmount;
    bucket.vatAmount += vat;
    bucket.totalAmount += r.allocatedSupplyAmount + vat;
    bucket.confirmedAllocationCount += 1;
  }

  return Array.from(byVendor.values()).sort((a, b) =>
    a.vendorName.localeCompare(b.vendorName, "ko-KR")
  );
}

export async function getMonthlyConfirmedAllocationTotals(
  yearMonth: string
): Promise<ConfirmedVendorAllocationSummary[]> {
  const allocations = await prisma.allocation.findMany({
    where: {
      yearMonth,
      status: { in: ["AUTO", "CONFIRMED"] },
    },
    include: {
      statementLine: {
        include: {
          statement: {
            include: { vendor: true },
          },
        },
      },
    },
  });

  return summarizeConfirmedAllocationsByVendor(
    allocations.map((a) => {
      const vendor = a.statementLine.statement.vendor;
      return {
        vendorId: vendor?.id ?? a.statementLine.vendorId ?? a.statementLine.vendorNameRaw,
        vendorName: vendor?.name ?? a.statementLine.vendorNameRaw,
        businessRegNo: vendor?.businessRegNo ?? null,
        taxType: a.statementLine.taxType,
        allocatedSupplyAmount: a.allocatedSupplyAmount,
        status: a.status,
      };
    })
  );
}
