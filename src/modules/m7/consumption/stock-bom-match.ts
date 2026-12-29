import Decimal from "decimal.js";
import { dec } from "../shared/decimal";
import { isSalesItem } from "./stock-material-check";

export interface BomMaterialCandidate {
  ecountCode: string;
  name: string;
  spec: string | null;
  rawNameAliases: string[];
}

export interface StockRowForMatch {
  warehouseCode: string;
  itemCode: string;
  itemName?: string | null;
  /** 품목 구분. 완제품·상품은 BOM 자재로 매핑할 대상이 아닙니다. */
  itemKind?: string | null;
  qty: string;
  usable: boolean;
}

export interface UnmatchedStockSuggestion {
  warehouseCode: string;
  itemCode: string;
  itemName: string | null;
  qty: string;
  usable: boolean;
  suggestedBomCode: string | null;
  suggestedBomName: string | null;
  matchScore: number;
}

const STOCK_ALIAS_PREFIX = "stockCode:";

export function makeStockCodeAlias(rawStockCode: string): string {
  return `${STOCK_ALIAS_PREFIX}${rawStockCode.trim().toUpperCase()}`;
}

/**
 * Build a map of uppercase ECOUNT stock itemCode -> canonical BOM materialItemCode
 * from Item.rawNameAliases entries prefixed with "stockCode:".
 */
export function buildStockCodeAliasMap(bomMaterials: BomMaterialCandidate[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of bomMaterials) {
    for (const raw of m.rawNameAliases) {
      const s = raw.trim();
      if (s.toLowerCase().startsWith(STOCK_ALIAS_PREFIX.toLowerCase())) {
        const src = s.slice(STOCK_ALIAS_PREFIX.length).trim().toUpperCase();
        if (src) map.set(src, m.ecountCode);
      }
    }
  }
  return map;
}

/**
 * Apply saved stockCode aliases to parsed stock rows before snapshot import,
 * aggregating quantities with Decimal when two raw stock codes map to the same (warehouse, bomCode).
 */
export function applyStockCodeAliases<
  T extends { warehouseCode: string; itemCode: string; qty: Decimal | string; usable?: boolean }
>(
  rows: T[],
  aliasMap: Map<string, string>
): { rows: T[]; remappedCount: number } {
  if (aliasMap.size === 0) return { rows, remappedCount: 0 };
  let remappedCount = 0;
  const merged = new Map<string, T>();

  for (const r of rows) {
    const mappedCode = aliasMap.get(r.itemCode.trim().toUpperCase());
    const finalCode = mappedCode ?? r.itemCode;
    if (mappedCode && mappedCode !== r.itemCode) remappedCount++;
    const key = `${r.warehouseCode}\u0001${finalCode}\u0001${r.usable !== false ? "1" : "0"}`;
    const prev = merged.get(key);
    if (prev) {
      const summed = dec(prev.qty).plus(dec(r.qty));
      merged.set(key, {
        ...prev,
        qty: typeof prev.qty === "string" ? summed.toString() : summed,
      });
    } else {
      merged.set(key, { ...r, itemCode: finalCode });
    }
  }

  return { rows: [...merged.values()], remappedCount };
}

function normTokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/인클리어/g, "inclear")
    .replace(/웨트러스트/g, "wettrust")
    .replace(/단상자/g, "sbx")
    .replace(/인박스|이너카톤/g, "ibx")
    .replace(/아웃박스|아웃카톤/g, "obx")
    .replace(/개별포장지?|파우치/g, "pkg")
    .replace(/스티커|라벨/g, "stk")
    .replace(/설명서/g, "man")
    .replace(/[^a-z0-9가-힣]+/g, " ")
    .split(" ")
    .filter((t) => t.length >= 2);
}

/**
 * Find positive-qty stock rows whose itemCode does not match any EFFECTIVE BOM material,
 * and suggest the closest BOM material candidate by normalized name/code token overlap.
 * 완제품·상품은 빼고, 서로 다른 단어가 둘 이상 겹칠 때만 추천합니다(ADR-006).
 */
export function findUnmatchedStockRows(
  stockRows: StockRowForMatch[],
  bomMaterials: BomMaterialCandidate[]
): UnmatchedStockSuggestion[] {
  const bomCodeSet = new Set(bomMaterials.map((b) => b.ecountCode.toUpperCase()));
  const bomTokenized = bomMaterials.map((b) => ({
    mat: b,
    tokens: new Set(normTokens(`${b.ecountCode} ${b.name} ${b.spec ?? ""}`)),
  }));

  const unmatched: UnmatchedStockSuggestion[] = [];
  for (const r of stockRows) {
    if (!dec(r.qty).gt(0)) continue;
    if (bomCodeSet.has(r.itemCode.toUpperCase())) continue;
    if (isSalesItem(r.itemKind)) continue;

    const srcTokens = [...new Set(normTokens(`${r.itemCode} ${r.itemName ?? ""}`))];
    let best: { code: string; name: string; score: number } | null = null;
    if (srcTokens.length > 0) {
      for (const cand of bomTokenized) {
        let score = 0;
        for (const t of srcTokens) {
          if (cand.tokens.has(t)) score += 3;
        }
        if (score >= 6 && (!best || score > best.score)) {
          best = { code: cand.mat.ecountCode, name: cand.mat.name, score };
        }
      }
    }

    unmatched.push({
      warehouseCode: r.warehouseCode,
      itemCode: r.itemCode,
      itemName: r.itemName ?? null,
      qty: r.qty,
      usable: r.usable,
      suggestedBomCode: best?.code ?? null,
      suggestedBomName: best?.name ?? null,
      matchScore: best?.score ?? 0,
    });
  }

  // Prioritize Sejong (W-SJ) first, then highest match score, then itemCode
  unmatched.sort((a, b) => {
    const aSj = a.warehouseCode === "W-SJ" ? 0 : 1;
    const bSj = b.warehouseCode === "W-SJ" ? 0 : 1;
    if (aSj !== bSj) return aSj - bSj;
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    return a.itemCode.localeCompare(b.itemCode);
  });

  return unmatched;
}
