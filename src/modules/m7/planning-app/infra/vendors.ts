import type { Prisma } from "@prisma/client";

/** An active item default takes priority over its most recent non-cancelled purchase. */
export async function preferredM7Vendors(
  db: Prisma.TransactionClient,
  items: { id: string; vendorId: string | null }[],
  activeVendorIds: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const preferred = new Map<string, string>();
  const missing = [];
  for (const item of items) {
    if (item.vendorId && activeVendorIds.has(item.vendorId)) preferred.set(item.id, item.vendorId);
    else missing.push(item.id);
  }
  if (!missing.length || !activeVendorIds.size) return preferred;

  const recent = await db.purchaseOrderLine.findMany({
    where: { itemId: { in: missing }, order: { status: { not: "CANCELLED" }, vendor: { isActive: true } } },
    distinct: ["itemId"],
    orderBy: [{ order: { orderDate: "desc" } }, { createdAt: "desc" }, { id: "desc" }],
    select: { itemId: true, order: { select: { vendorId: true } } },
  });
  for (const line of recent) if (line.itemId) preferred.set(line.itemId, line.order.vendorId);
  return preferred;
}
