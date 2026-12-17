// item-master: ECOUNT 품목의 읽기 전용 사본. ECOUNT가 품번의 주인입니다.
import { Decimal, dec } from "../shared/decimal";
import type { Cell } from "../excel-io";

export type ItemKind = "FINISHED" | "MATERIAL" | "GOODS";

export interface Item {
  ecountCode: string; // 앞뒤 공백만 지운 문자열(A10)
  kind: ItemKind;
  category: string; // ECOUNT 품목구분 원문(제품·부재료·원재료·반제품·상품)
  name: string;
  spec: string | null; // ECOUNT 규격명 원문
  stockUnit: string | null; // 규격명이 단위일 때만(EA, g, m …), 아니면 null = 모름
  active: boolean;
  inventoryTracked: boolean; // ECOUNT 재고수량관리 대상 여부
}

export interface UnitConversion {
  itemCode: string;
  bomUnit: string;
  factor: Decimal; // bomUnit 1 = stockUnit factor
  verifiedBy: string | null;
  verifiedAt: Date | null;
}

export interface ItemCatalog {
  get(code: string): Item | undefined;
  conversion(code: string, bomUnit: string): UnitConversion | undefined;
}

export function normCode(v: Cell | undefined): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

const UNIT_ALIASES: Record<string, string> = {
  EA: "EA", PCS: "EA", 개: "EA", 매: "매", SET: "SET", G: "g", KG: "kg", M: "m", ML: "mL", L: "L", 롤: "롤", ROLL: "롤",
};

/** 단위 표기를 정규화합니다. 단위가 아니면 null(예: '3PCS', '52×22×170'). */
export function normUnit(v: Cell | undefined): string | null {
  const s = normCode(v);
  if (!s) return null;
  return UNIT_ALIASES[s.toUpperCase()] ?? UNIT_ALIASES[s] ?? null;
}

/** 셀 수 단위끼리는 1:1로 봅니다(가정 I-1: 라벨·스티커 '매'와 ECOUNT 'EA'는 같은 낱개). */
const COUNT_CLASS = new Set(["EA", "매"]);

export function sameUnit(bomUnit: string, stockUnit: string): boolean {
  if (bomUnit === stockUnit) return true;
  return COUNT_CLASS.has(bomUnit) && COUNT_CLASS.has(stockUnit);
}

/**
 * BOM 단위 → 재고 단위 환산 계수. 재고 단위를 모르면(규격명이 단위가 아님) 같다고 봅니다(가정 I-2).
 * 다르면 사람이 확인한 UnitConversion이 있어야 합니다.
 */
export function resolveConversion(
  catalog: ItemCatalog,
  code: string,
  bomUnit: string,
): { status: "SAME"; factor: Decimal } | { status: "VERIFIED"; factor: Decimal } | { status: "MISSING" | "UNVERIFIED" } {
  const item = catalog.get(code);
  if (!item || item.stockUnit === null || sameUnit(bomUnit, item.stockUnit)) return { status: "SAME", factor: dec(1) };
  const conv = catalog.conversion(code, bomUnit);
  if (!conv) return { status: "MISSING" };
  if (!conv.verifiedBy || !conv.verifiedAt) return { status: "UNVERIFIED" };
  return { status: "VERIFIED", factor: conv.factor };
}

const KIND_BY_CATEGORY: Record<string, ItemKind> = {
  제품: "FINISHED", 상품: "GOODS", 원재료: "MATERIAL", 부재료: "MATERIAL", 반제품: "MATERIAL",
};

export const ECOUNT_ITEM_HEADER = ["품목구분", "품목코드", "품목명", "규격명", "국문명", "출고단가", "재고수량관리"] as const;

/** ECOUNT 품목등록 내보내기 행(머리글 순서)을 Item으로. 알 수 없는 구분은 오류로 돌려줍니다. */
export function parseEcountItems(header: string[], rows: Cell[][]): { items: Item[]; errors: string[] } {
  const idx = Object.fromEntries(ECOUNT_ITEM_HEADER.map((h) => [h, header.indexOf(h)]));
  const errors: string[] = [];
  for (const h of ECOUNT_ITEM_HEADER) if (idx[h] < 0 && h !== "국문명" && h !== "출고단가") errors.push(`머리글 '${h}' 없음`);
  if (errors.length) return { items: [], errors };
  const items: Item[] = [];
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const code = normCode(r[idx["품목코드"]]);
    if (!code) return;
    const category = String(r[idx["품목구분"]] ?? "").replace(/[[\]]/g, "").trim();
    const kind = KIND_BY_CATEGORY[category];
    if (!kind) {
      errors.push(`${i + 2}행 ${code}: 알 수 없는 품목구분 '${category}'`);
      return;
    }
    if (seen.has(code)) {
      errors.push(`${i + 2}행 ${code}: 품목코드 중복`);
      return;
    }
    seen.add(code);
    const spec = normCode(r[idx["규격명"]]);
    items.push({
      ecountCode: code,
      kind,
      category,
      name: String(r[idx["품목명"]] ?? "").trim(),
      spec,
      stockUnit: normUnit(spec),
      active: true,
      inventoryTracked: String(r[idx["재고수량관리"]] ?? "").trim() !== "수량관리제외",
    });
  });
  return { items, errors };
}

/** 가져오기 계획: 같은 파일을 다시 올리면 바뀌는 것이 없습니다. 목록에서 사라진 품목은 비활성으로 둡니다. */
export function planItemImport(existing: Item[], incoming: Item[]) {
  const ex = new Map(existing.map((i) => [i.ecountCode, i]));
  const inc = new Map(incoming.map((i) => [i.ecountCode, i]));
  const created: Item[] = [];
  const updated: Item[] = [];
  let unchanged = 0;
  for (const it of incoming) {
    const old = ex.get(it.ecountCode);
    if (!old) created.push(it);
    else if (JSON.stringify(old) !== JSON.stringify(it)) updated.push(it);
    else unchanged++;
  }
  const deactivated = existing.filter((i) => i.active && !inc.has(i.ecountCode)).map((i) => ({ ...i, active: false }));
  return { created, updated, deactivated, unchanged };
}

export class MapCatalog implements ItemCatalog {
  private items = new Map<string, Item>();
  private convs = new Map<string, UnitConversion>();
  constructor(items: Item[] = [], conversions: UnitConversion[] = []) {
    items.forEach((i) => this.items.set(i.ecountCode, i));
    conversions.forEach((c) => this.convs.set(`${c.itemCode}|${c.bomUnit}`, c));
  }
  get(code: string) {
    return this.items.get(code);
  }
  conversion(code: string, bomUnit: string) {
    return this.convs.get(`${code}|${bomUnit}`);
  }
  all() {
    return [...this.items.values()];
  }
  with(items: Item[]): MapCatalog {
    return new MapCatalog([...this.all(), ...items], [...this.convs.values()]);
  }
}
