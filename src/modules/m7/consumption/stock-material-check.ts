// 부자재 재고 대신 완제품 재고 파일을 올리는 실수를 찾습니다(ADR-006).
export type StockItemKind = "FINISHED" | "GOODS" | "MATERIAL";

/** 완제품과 상품은 파는 물건이라 BOM 자재 재고로 보지 않습니다. */
export const isSalesItem = (kind: string | null | undefined): boolean => kind === "FINISHED" || kind === "GOODS";

export interface WarehouseWithoutMaterials {
  warehouseCode: string;
  finishedRows: number;
  otherRows: number;
}

/** BOM 자재가 한 행도 없는 창고. 적용 중 BOM이 없으면 무엇이 자재인지 알 수 없어 판단하지 않습니다. */
export function warehousesWithoutMaterials(
  rows: { warehouseCode: string; itemCode: string }[],
  bomMaterialCodes: Set<string>,
  kindByCode: Map<string, StockItemKind>,
): WarehouseWithoutMaterials[] {
  if (bomMaterialCodes.size === 0) return [];
  const materials = new Set([...bomMaterialCodes].map((c) => c.toUpperCase()));
  const byWarehouse = new Map<string, WarehouseWithoutMaterials & { hasMaterial: boolean }>();
  for (const r of rows) {
    const w = byWarehouse.get(r.warehouseCode) ?? { warehouseCode: r.warehouseCode, finishedRows: 0, otherRows: 0, hasMaterial: false };
    if (materials.has(r.itemCode.toUpperCase())) w.hasMaterial = true;
    else if (isSalesItem(kindByCode.get(r.itemCode))) w.finishedRows++;
    else w.otherRows++;
    byWarehouse.set(r.warehouseCode, w);
  }
  return [...byWarehouse.values()].filter((w) => !w.hasMaterial).map(({ hasMaterial: _, ...w }) => w);
}
