import type {
  AllocatablePoLine,
  AllocatableStatementLine,
  AllocationCandidate,
  UnitConversionRule,
} from "./types";

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

/**
 * ADR-001 Remaining Quantity Formula:
 * 남은 수량 = 발주 수량 − 확정된 배분 합계(AUTO | CONFIRMED) − 잔량 종결분
 */
export function computePoLineRemainingQty(params: {
  orderQty: number;
  confirmedAllocationsPoQty: number;
  closedShortageQty: number;
}): number {
  const raw =
    params.orderQty -
    params.confirmedAllocationsPoQty -
    params.closedShortageQty;
  const rounded = round6(raw);
  return rounded <= 0.000001 ? 0 : rounded;
}

function normUnit(u: string): string {
  const s = u.trim().toLowerCase();
  if (s === "롤" || s === "rl" || s === "r/l" || s === "roll") return "r/l";
  if (s === "개" || s === "매" || s === "장" || s === "pcs" || s === "ea") return "ea";
  return s;
}

function normVendor(v: string): string {
  return v
    .replace(/주식회사|\(주\)|㈜|\s+/g, "")
    .trim()
    .toLowerCase();
}

function normCode(c: string | null | undefined): string {
  if (!c) return "";
  return c.replace(/\s+/g, "").toUpperCase();
}

function stripPackagingDecorators(name: string): string {
  return name
    .replace(/\(사급\)|-사급/g, "")
    .replace(/\(카토너용\)|\(카터너용\)/g, "")
    .replace(/-\d+차|\(\d+차\)/g, "")
    .replace(/-wt\b|\(wt\)/gi, "")
    .toLowerCase();
}

function normItemCompact(name: string): string {
  return stripPackagingDecorators(name).replace(/[^0-9a-z가-힣]/g, "");
}

function tokenizeItem(name: string): string[] {
  return stripPackagingDecorators(name)
    .split(/[^0-9a-z가-힣.]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

function scoreItemSimilarity(
  stmtLine: AllocatableStatementLine,
  poLine: AllocatablePoLine
): number {
  // If both carry explicit master itemIds: exact match = 60, mismatch = 0
  if (stmtLine.itemId && poLine.itemId) {
    return stmtLine.itemId === poLine.itemId ? 60 : 0;
  }

  // Exact item code match
  const sCode = normCode(stmtLine.itemCode);
  const pCode = normCode(poLine.itemCode);
  if (sCode && pCode && sCode.length >= 6 && sCode === pCode) {
    return 55;
  }

  const sCompact = normItemCompact(stmtLine.itemName);
  const pCompact = normItemCompact(poLine.itemName);
  if (!sCompact || !pCompact) return 0;

  if (sCompact === pCompact) return 50;
  if (
    sCompact.length >= 5 &&
    pCompact.length >= 5 &&
    (sCompact.includes(pCompact) || pCompact.includes(sCompact))
  ) {
    return 42;
  }

  const sTokens = tokenizeItem(stmtLine.itemName);
  const pTokens = new Set(tokenizeItem(poLine.itemName));
  if (sTokens.length === 0 || pTokens.size === 0) return 0;

  let overlap = 0;
  for (const t of sTokens) {
    if (pTokens.has(t)) overlap += 1;
  }
  const unionSize = new Set([...sTokens, ...pTokens]).size;
  const jaccard = unionSize > 0 ? overlap / unionSize : 0;

  if (jaccard >= 0.55) return 38;
  // For USAGE basis (e.g., CNM 1.7g 용기세트 vs 용기 세트(1.7g용 백색)), allow core token + unit price match
  if (stmtLine.billingBasis === "USAGE" && overlap >= 2) return 35;

  return 0;
}

export function resolveUnitConversion(params: {
  stmtLine: AllocatableStatementLine;
  poLine: AllocatablePoLine;
  conversionRules?: UnitConversionRule[];
}): { factor: number; converted: boolean } {
  const poU = normUnit(params.poLine.unit);
  const stU = normUnit(params.stmtLine.unit);
  if (poU === stU) {
    return { factor: 1, converted: false };
  }

  const rules = params.conversionRules ?? [];
  for (const r of rules) {
    if (normUnit(r.poUnit) !== poU || normUnit(r.statementUnit) !== stU) {
      continue;
    }
    if (r.vendorKey) {
      const vk = normVendor(r.vendorKey);
      if (
        !normVendor(params.poLine.vendorName).includes(vk) &&
        !normVendor(params.stmtLine.vendorName).includes(vk)
      ) {
        continue;
      }
    }
    if (r.itemId && r.itemId !== params.poLine.itemId && r.itemId !== params.stmtLine.itemId) {
      continue;
    }
    if (r.itemKeyword) {
      const kw = r.itemKeyword.toLowerCase();
      const hay = `${params.poLine.itemName} ${params.stmtLine.itemName} ${
        params.stmtLine.rawItemName ?? ""
      }`.toLowerCase();
      if (!hay.includes(kw)) {
        continue;
      }
    }
    return { factor: r.factor, converted: r.factor !== 1 };
  }

  return { factor: 1, converted: false };
}

function isTaggedClosedInDifferentMonth(
  sourceClosingTag: string | null | undefined,
  targetYearMonth: string
): boolean {
  if (!sourceClosingTag) return false;
  const tag = sourceClosingTag.trim();
  if (!tag.includes("마감")) return false;
  const targetMonthNum = Number(targetYearMonth.split("-")[1] || 0);
  const expectedPrefix = `${targetMonthNum}월`;
  return !tag.startsWith(expectedPrefix);
}

/**
 * PURE MATCHING FUNCTION:
 * Generates and scores candidate PO lines for a single statement line.
 * Never mutates state and never decides AUTO vs PROPOSED.
 */
export function scoreStatementLineCandidates(params: {
  stmtLine: AllocatableStatementLine;
  poLines: AllocatablePoLine[];
  inFlightAllocatedByPoId?: ReadonlyMap<string, number>;
  conversionRules?: UnitConversionRule[];
}): AllocationCandidate[] {
  const { stmtLine, poLines, inFlightAllocatedByPoId, conversionRules } = params;
  const candidates: AllocationCandidate[] = [];

  for (const poLine of poLines) {
    const sameVendor =
      (stmtLine.vendorId && poLine.vendorId && stmtLine.vendorId === poLine.vendorId) ||
      normVendor(stmtLine.vendorName) === normVendor(poLine.vendorName);
    if (!sameVendor) continue;

    const itemMatchScore = scoreItemSimilarity(stmtLine, poLine);
    if (itemMatchScore <= 0) continue;

    const { factor, converted } = resolveUnitConversion({
      stmtLine,
      poLine,
      conversionRules,
    });

    const poUnitQty = round6(stmtLine.billedQty / factor);
    const billedPoUnitPrice = round6(stmtLine.billedUnitPrice * factor);
    const unitPriceMatched = Math.abs(billedPoUnitPrice - poLine.unitPrice) < 0.005;

    const inFlight = inFlightAllocatedByPoId?.get(poLine.id) ?? 0;
    const remainingPoQty = computePoLineRemainingQty({
      orderQty: poLine.orderQty,
      confirmedAllocationsPoQty: poLine.priorConfirmedPoQty + inFlight,
      closedShortageQty: poLine.closedShortageQty,
    });

    const priorMonthClosed = isTaggedClosedInDifferentMonth(
      poLine.sourceClosingTag,
      stmtLine.yearMonth
    );
    const isAlreadyClosed = remainingPoQty <= 0.0005 || priorMonthClosed;

    let totalScore = itemMatchScore;
    if (unitPriceMatched) totalScore += 20;
    if (!isAlreadyClosed) totalScore += 10;
    if (!isAlreadyClosed && Math.abs(remainingPoQty - poUnitQty) < 0.0005) {
      totalScore += 10;
    }

    candidates.push({
      poLine,
      itemMatchScore,
      totalScore,
      conversionFactor: factor,
      unitConverted: converted,
      poUnitQty,
      billedPoUnitPrice,
      unitPriceMatched,
      remainingPoQty,
      isAlreadyClosed,
    });
  }

  return candidates.sort((a, b) => {
    if (a.isAlreadyClosed !== b.isAlreadyClosed) {
      return a.isAlreadyClosed ? 1 : -1;
    }
    // FIFO among equally matched open POs
    if (b.totalScore !== a.totalScore) {
      return b.totalScore - a.totalScore;
    }
    const dateCmp = a.poLine.orderDate.localeCompare(b.poLine.orderDate);
    if (dateCmp !== 0) return dateCmp;
    return a.poLine.id.localeCompare(b.poLine.id);
  });
}
