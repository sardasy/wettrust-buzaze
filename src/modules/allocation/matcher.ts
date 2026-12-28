import type {
  AllocatablePoLine,
  AllocatableStatementLine,
  AllocationCandidate,
  UnitConversionRule,
  VendorItemAliasEntry,
} from "./types";

function normText(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .replace(/\r?\n/g, " ")
    .replace(/[\s\-_/()[\]·.,*™®]/g, "")
    .toLowerCase();
}

function normUnit(u: string | null | undefined): string {
  const s = (u ?? "").trim().toLowerCase();
  if (s === "ea" || s === "개" || s === "매" || s === "장" || s === "pcs") return "ea";
  if (s === "r/l" || s === "rl" || s === "롤" || s === "roll") return "r/l";
  if (s === "kg" || s === "킬로그램") return "kg";
  if (s === "통" || s === "drum" || s === "can") return "통";
  return s || "ea";
}

function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[()[\]·.,*™®/\\_-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

export function computeItemMatchScore(
  stmt: Pick<AllocatableStatementLine, "itemId" | "itemCode" | "itemName" | "rawItemName">,
  po: Pick<AllocatablePoLine, "itemId" | "itemCode" | "itemName">
): number {
  if (stmt.itemId && po.itemId && stmt.itemId === po.itemId) return 100;
  if (stmt.itemCode && po.itemCode && normText(stmt.itemCode) === normText(po.itemCode)) {
    return 95;
  }

  const sNames = [stmt.itemName, stmt.rawItemName].filter(Boolean).map(normText);
  const pName = normText(po.itemName);
  if (!pName) return 0;

  for (const sn of sNames) {
    if (!sn) continue;
    if (sn === pName) return 90;
    if (sn.length >= 4 && (sn.includes(pName) || pName.includes(sn))) return 75;
  }

  const sTokens = new Set([
    ...tokenize(stmt.itemName),
    ...tokenize(stmt.rawItemName ?? ""),
  ]);
  const pTokens = tokenize(po.itemName);
  if (sTokens.size === 0 || pTokens.length === 0) return 0;

  let hit = 0;
  for (const pt of pTokens) {
    if (sTokens.has(pt)) hit += 1;
  }
  const jaccard = hit / (sTokens.size + pTokens.length - hit);
  if (jaccard >= 0.5) return Math.round(50 + jaccard * 30);
  if (hit >= 2) return 45;
  return 0;
}

export function resolveUnitConversion(params: {
  stmtLine: AllocatableStatementLine;
  poLine: AllocatablePoLine;
  rules: UnitConversionRule[];
}): { factor: number; converted: boolean } {
  const poU = normUnit(params.poLine.unit);
  const stU = normUnit(params.stmtLine.unit);
  if (poU === stU) {
    return { factor: 1, converted: false };
  }

  const vendorNorm = normText(params.poLine.vendorName);
  const poItemNorm = normText(params.poLine.itemName);
  const stItemNorm = normText(params.stmtLine.itemName);

  for (const rule of params.rules) {
    if (normUnit(rule.poUnit) !== poU || normUnit(rule.statementUnit) !== stU) {
      continue;
    }
    if (rule.vendorKey && !vendorNorm.includes(normText(rule.vendorKey))) {
      continue;
    }
    if (
      rule.itemId &&
      params.poLine.itemId &&
      rule.itemId !== params.poLine.itemId
    ) {
      continue;
    }
    if (rule.itemKeyword) {
      const kw = normText(rule.itemKeyword);
      if (!poItemNorm.includes(kw) && !stItemNorm.includes(kw)) {
        continue;
      }
    }
    return { factor: rule.factor, converted: true };
  }

  return { factor: 1, converted: false };
}

export function computePoLineRemainingQty(params: {
  orderQty: number;
  confirmedAllocationsPoQty: number;
  closedShortageQty: number;
}): number {
  const rem =
    params.orderQty - params.confirmedAllocationsPoQty - params.closedShortageQty;
  return Math.max(0, Math.round(rem * 1_000_000) / 1_000_000);
}

function sameVendor(stmt: AllocatableStatementLine, po: AllocatablePoLine): boolean {
  if (stmt.vendorId && po.vendorId && stmt.vendorId === po.vendorId) return true;
  return normText(stmt.vendorName) === normText(po.vendorName);
}

function matchesVendorAlias(
  stmt: AllocatableStatementLine,
  po: AllocatablePoLine,
  aliases: VendorItemAliasEntry[]
): boolean {
  if (aliases.length === 0) return false;
  const stmtNames = new Set(
    [stmt.rawItemName, stmt.itemName].filter(Boolean).map(normText)
  );
  const poNameNorm = normText(po.itemName);
  for (const alias of aliases) {
    if (alias.vendorId !== stmt.vendorId && alias.vendorId !== po.vendorId) {
      continue;
    }
    if (!stmtNames.has(normText(alias.statementName))) {
      continue;
    }
    if (alias.itemId && po.itemId && alias.itemId === po.itemId) {
      return true;
    }
    if (normText(alias.poItemName) === poNameNorm) {
      return true;
    }
  }
  return false;
}

export function scoreStatementLineCandidates(params: {
  stmtLine: AllocatableStatementLine;
  poLines: AllocatablePoLine[];
  inFlightAllocatedByPoId: Map<string, number>;
  conversionRules?: UnitConversionRule[];
  vendorAliases?: VendorItemAliasEntry[];
}): AllocationCandidate[] {
  const rules = params.conversionRules ?? [];
  const aliases = params.vendorAliases ?? [];
  const candidates: AllocationCandidate[] = [];

  for (const po of params.poLines) {
    if (!sameVendor(params.stmtLine, po)) continue;

    // ADR-002 결정 4: 두 줄의 품목 기준정보(itemId)가 모두 있고 서로 다르면 충돌
    const itemIdMismatch = Boolean(
      params.stmtLine.itemId && po.itemId && params.stmtLine.itemId !== po.itemId
    );

    const matchedByAlias = !itemIdMismatch && matchesVendorAlias(params.stmtLine, po, aliases);
    let itemMatchScore = itemIdMismatch ? 0 : computeItemMatchScore(params.stmtLine, po);
    if (matchedByAlias) {
      itemMatchScore = Math.max(itemMatchScore, 95);
    }

    const poNameNorm = normText(po.itemName);
    const exactNameMatch =
      !itemIdMismatch &&
      [params.stmtLine.itemName, params.stmtLine.rawItemName]
        .filter(Boolean)
        .some((n) => normText(n) === poNameNorm);

    const conv = resolveUnitConversion({
      stmtLine: params.stmtLine,
      poLine: po,
      rules,
    });

    const poUnitQty =
      Math.round((params.stmtLine.billedQty / conv.factor) * 1_000_000) / 1_000_000;
    const billedPoUnitPrice =
      Math.round(params.stmtLine.billedUnitPrice * conv.factor * 100) / 100;
    const priceDiff = Math.abs(billedPoUnitPrice - po.unitPrice);
    const unitPriceMatched = priceDiff <= 0.01;

    const inFlight = params.inFlightAllocatedByPoId.get(po.id) ?? 0;
    const remainingPoQty = computePoLineRemainingQty({
      orderQty: po.orderQty,
      confirmedAllocationsPoQty: po.priorConfirmedPoQty + inFlight,
      closedShortageQty: po.closedShortageQty,
    });

    const isAlreadyClosed =
      Boolean(po.sourceClosingTag && po.sourceClosingTag.trim().length > 0) ||
      remainingPoQty <= 0.0005;

    const exactRemainingQty =
      !isAlreadyClosed && Math.abs(poUnitQty - remainingPoQty) <= 0.0005;
    const withinRemainingQty =
      !isAlreadyClosed && poUnitQty <= remainingPoQty + 0.0005;
    const exactOrderQtyClosed =
      isAlreadyClosed && Math.abs(poUnitQty - po.orderQty) <= 0.0005;

    // ADR-002 결정 4: 품명이 달라도 같은 업체에서 환산 단가와 수량 조건이 맞으면 후보로 포함
    const eligibleByQtyPrice =
      unitPriceMatched && (exactRemainingQty || withinRemainingQty || exactOrderQtyClosed);

    if (itemMatchScore <= 0 && !eligibleByQtyPrice) {
      continue;
    }

    const matchedByQtyPriceOnly = itemMatchScore <= 0;

    let totalScore = itemMatchScore;
    if (unitPriceMatched) totalScore += 30;
    else totalScore -= 30;

    if (!isAlreadyClosed) {
      if (exactRemainingQty) {
        totalScore += 30;
      } else if (withinRemainingQty) {
        totalScore += 15;
      }
    } else {
      totalScore -= 40;
    }

    if (itemIdMismatch) {
      totalScore -= 25;
    }

    candidates.push({
      poLine: po,
      itemMatchScore,
      totalScore,
      conversionFactor: conv.factor,
      unitConverted: conv.converted,
      poUnitQty,
      billedPoUnitPrice,
      unitPriceMatched,
      remainingPoQty,
      isAlreadyClosed,
      itemIdMismatch,
      matchedByAlias,
      matchedByQtyPriceOnly,
      exactNameMatch,
    });
  }

  candidates.sort((a, b) => {
    if (a.isAlreadyClosed !== b.isAlreadyClosed) {
      return a.isAlreadyClosed ? 1 : -1;
    }
    if (a.totalScore !== b.totalScore) return b.totalScore - a.totalScore;
    if (a.poLine.orderDate !== b.poLine.orderDate) {
      return a.poLine.orderDate.localeCompare(b.poLine.orderDate);
    }
    return a.poLine.poNumber.localeCompare(b.poLine.poNumber);
  });

  return candidates;
}
