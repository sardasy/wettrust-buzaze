import type { Prisma } from "@prisma/client";
import { dec, type Decimal } from "../../shared/decimal";
import { isReflectedInStock } from "../../shared/time";
import { isDeductionInStock, stockAsOf } from "../stock-cutoff";
import { INITIAL_EMPTY_STOCK, PrismaPlanningStore, readLatestStock } from "./prisma";
import { PrismaOpenPurchasePort } from "./open-purchases-prisma";

/**
 * 창고이동에 쓸 수 있는 수량 = 사용가능 재고 − 미반영 차감 + 미반영 입고 − 진행 중 이동(ADR-004).
 * MRP의 세종 가용재고와 같은 규칙이라, MRP가 권고한 이동이 여기서 막히지 않습니다. 재고 자료가 없으면 null을 돌려줍니다.
 * 진행 중 이동은 부를 때마다 다시 읽으므로, 품목 잠금을 잡은 뒤에 돌려받은 함수를 부르세요.
 */
export async function transferAvailability(tx: Prisma.TransactionClient, warehouseCode: string): Promise<(itemCode: string) => Promise<number | null>> {
  const stock = await readLatestStock(tx);
  if (!stock || stock.fileSha256 === INITIAL_EMPTY_STOCK) return async () => null;
  const store = new PrismaPlanningStore(tx);
  const asOf = stockAsOf(stock, warehouseCode);
  const manufacturers = await tx.manufacturer.findMany({ where: { ecountWarehouseCode: warehouseCode }, select: { id: true } });
  const here = new Set(manufacturers.map((m) => m.id));

  const onHand = new Map<string, Decimal>();
  const add = (itemCode: string, qty: Decimal) => onHand.set(itemCode, (onHand.get(itemCode) ?? dec(0)).plus(qty));
  for (const r of stock.rows) if (r.warehouseCode === warehouseCode && r.usable !== false) add(r.itemCode, r.qty);
  for (const p of await store.postings()) {
    if (p.warehouseCode === warehouseCode && !isDeductionInStock(p, stock)) add(p.materialItemCode, p.qty.neg());
  }
  for (const r of await new PrismaOpenPurchasePort(tx).listReceipts()) {
    if (here.has(r.manufacturerId) && !isReflectedInStock(r.receivedOn, asOf)) add(r.materialItemCode, r.qty);
  }

  return async (itemCode) => {
    let available = onHand.get(itemCode) ?? dec(0);
    for (const t of await store.openTransfers()) {
      if (t.fromWarehouseCode !== warehouseCode || t.materialItemCode !== itemCode) continue;
      if (t.status === "EXPORTED" && isReflectedInStock(t.expectedDate, asOf)) continue;
      available = available.minus(t.qty);
    }
    return Math.max(0, available.toNumber());
  };
}
