export type BomTransitionMode = "EXHAUST_OLD_FIRST" | "IMMEDIATE_SWITCH" | "DISPOSE_OLD";

export const BOM_TRANSITION_MODE_LABEL: Record<BomTransitionMode, string> = {
  EXHAUST_OLD_FIRST: "구자재 소진 후 전환 (기존 재고 우선 사용)",
  IMMEDIATE_SWITCH: "즉시 신자재 전환 (구자재 보류·이동 제외)",
  DISPOSE_OLD: "즉시 신자재 전환 (구자재 폐기·이동 제외)",
};

export function isBomTransitionMode(v: string | null | undefined): v is BomTransitionMode {
  return v === "EXHAUST_OLD_FIRST" || v === "IMMEDIATE_SWITCH" || v === "DISPOSE_OLD";
}

export interface BomOldMaterialImpact {
  finishedItemCode: string;
  materialItemCode: string;
  remainingQty: number;
  byWarehouse: { warehouseCode: string; qty: number }[];
}

export function findBomTransitionImpacts(
  finishedItemCode: string,
  oldMaterialCodes: Iterable<string>,
  newMaterialCodes: Iterable<string>,
  stockRows: ReadonlyArray<{ warehouseCode: string; itemCode: string; qty: number; usable?: boolean }>
): BomOldMaterialImpact[] {
  const nextSet = new Set(newMaterialCodes);
  const removed = [...new Set(oldMaterialCodes)].filter((code) => !nextSet.has(code));
  if (removed.length === 0) return [];

  const impacts: BomOldMaterialImpact[] = [];
  for (const matCode of removed.sort()) {
    const byWh = new Map<string, number>();
    for (const row of stockRows) {
      if (row.itemCode !== matCode) continue;
      if (row.usable === false) continue;
      if (row.qty <= 0) continue;
      byWh.set(row.warehouseCode, (byWh.get(row.warehouseCode) ?? 0) + row.qty);
    }
    const entries = [...byWh.entries()]
      .filter(([, q]) => q > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([warehouseCode, qty]) => ({ warehouseCode, qty: Number(qty.toFixed(3)) }));
    const total = entries.reduce((s, e) => s + e.qty, 0);
    if (total > 0) {
      impacts.push({
        finishedItemCode,
        materialItemCode: matCode,
        remainingQty: Number(total.toFixed(3)),
        byWarehouse: entries,
      });
    }
  }
  return impacts;
}
