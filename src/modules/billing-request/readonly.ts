import { prisma } from "@/lib/prisma";
import { computeVendorBillingFingerprint } from "./fingerprint";

/**
 * STRICT READ-ONLY PROJECTION FOR CLOSING MODULE (ADR-002 · 조각 5).
 * `src/modules/closing` may ONLY import this file from `src/modules/billing-request`.
 */
export interface BillingRequestClosingProjectionItem {
  vendorId: string | null;
  vendorNameRaw: string;
  businessRegNoRaw: string | null;
  status:
    | "UNREQUESTED"
    | "IN_REVIEW"
    | "READY"
    | "REQUESTED"
    | "CHANGED_AFTER_REQUEST"
    | "INVOICE_VERIFIED";
  supplyAmount: bigint;
  vatAmount: bigint;
  totalAmount: bigint;
  verifiedInvoices: Array<{
    approvalNo: string;
    issueDate: string;
    supplyAmount: bigint;
    vatAmount: bigint;
  }>;
}

export async function getMonthlyBillingRequestProjection(
  yearMonth: string
): Promise<BillingRequestClosingProjectionItem[]> {
  const requests = await prisma.billingRequest.findMany({
    where: { yearMonth },
    include: {
      vendor: true,
      invoices: { orderBy: { verifiedAt: "asc" } },
    },
    orderBy: [{ roundNo: "desc" }],
  });

  if (requests.length === 0) {
    return [];
  }

  const statementLines = await prisma.statementLine.findMany({
    where: { yearMonth },
    include: {
      statement: { include: { vendor: true } },
      allocations: { orderBy: { id: "asc" } },
    },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
  });

  const linesByVendor = new Map<string, typeof statementLines>();
  const vendorMeta = new Map<string, { id: string; name: string; bizNo: string }>();

  for (const r of requests) {
    vendorMeta.set(r.vendorId, {
      id: r.vendor.id,
      name: r.vendor.name,
      bizNo: r.vendor.businessRegNo,
    });
  }
  for (const sl of statementLines) {
    const v = sl.statement.vendor;
    if (!v) continue;
    vendorMeta.set(v.id, { id: v.id, name: v.name, bizNo: v.businessRegNo });
    const arr = linesByVendor.get(v.id) ?? [];
    arr.push(sl);
    linesByVendor.set(v.id, arr);
  }

  const out: BillingRequestClosingProjectionItem[] = [];

  for (const [vendorId, meta] of vendorMeta.entries()) {
    const latestReq = requests.find((r) => r.vendorId === vendorId) ?? null;
    const vLines = linesByVendor.get(vendorId) ?? [];
    const currentFp = computeVendorBillingFingerprint(
      vLines.map((sl) => ({
        statementLineId: sl.id,
        rawItemName: sl.rawItemName,
        billedQty: String(sl.billedQty),
        billedUnitPrice: String(sl.billedUnitPrice),
        billedSupplyAmount: sl.billedSupplyAmount,
        billedVatAmount: sl.billedVatAmount,
        taxType: sl.taxType,
        paymentType: sl.paymentType,
        unitPriceBlank: sl.unitPriceBlank,
        allocations: sl.allocations.map((a) => ({
          poLineId: a.poLineId,
          status: a.status,
          allocatedSupplyAmount: a.allocatedSupplyAmount,
          remainingQtyAction: a.remainingQtyAction,
        })),
      }))
    );

    if (!latestReq) {
      out.push({
        vendorId,
        vendorNameRaw: meta.name,
        businessRegNoRaw: meta.bizNo,
        status: "UNREQUESTED",
        supplyAmount: 0n,
        vatAmount: 0n,
        totalAmount: 0n,
        verifiedInvoices: [],
      });
      continue;
    }

    const drifted =
      latestReq.status === "CHANGED_AFTER_REQUEST" ||
      latestReq.sourceFingerprint !== currentFp;

    out.push({
      vendorId,
      vendorNameRaw: meta.name,
      businessRegNoRaw: meta.bizNo,
      status: drifted
        ? "CHANGED_AFTER_REQUEST"
        : latestReq.status === "INVOICE_VERIFIED"
          ? "INVOICE_VERIFIED"
          : "REQUESTED",
      supplyAmount: latestReq.supplyAmount,
      vatAmount: latestReq.vatAmount,
      totalAmount: latestReq.totalAmount,
      verifiedInvoices: latestReq.invoices.map((inv) => ({
        approvalNo: inv.approvalNo,
        issueDate: inv.issueDate,
        supplyAmount: inv.supplyAmount,
        vatAmount: inv.vatAmount,
      })),
    });
  }

  return out;
}
