import { computePoLineRemainingQty, scoreStatementLineCandidates } from "./matcher";
import type {
  AllocatablePoLine,
  AllocatableStatementLine,
  AllocationCandidate,
  AllocationReasonCode,
  GeneratedAllocation,
  UnitConversionRule,
  VendorItemAliasEntry,
} from "./types";

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function normKey(s: string | null | undefined): string {
  return (s ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/[\s\-_/()[\]·.,*™®]/g, "")
    .toLowerCase()
    .trim();
}

function isNonPoBasis(basis: AllocatableStatementLine["billingBasis"]): boolean {
  return basis === "USAGE" || basis === "PASS_THROUGH" || basis === "GOODS";
}

function basisLabel(basis: AllocatableStatementLine["billingBasis"]): string {
  if (basis === "USAGE") return "사용량(USAGE)";
  if (basis === "PASS_THROUGH") return "하위 증빙(PASS_THROUGH)";
  if (basis === "GOODS") return "상품(GOODS)";
  return basis;
}

/**
 * PURE POLICY ENGINE (ADR-001 + ADR-002 결정 4 / 조각 1):
 * Decides whether a single statement line can be AUTO-allocated or must route to PROPOSED.
 */
export function decideAllocationsForStatementLine(params: {
  stmtLine: AllocatableStatementLine;
  candidates: AllocationCandidate[];
  forceAmbiguous?: boolean;
}): {
  consumedPoQtyById: Map<string, number>;
  allocations: GeneratedAllocation[];
} {
  const { stmtLine, candidates, forceAmbiguous = false } = params;
  const consumedPoQtyById = new Map<string, number>();

  // 0. 조각 1 #6: 단가 공란은 0원이나 무상으로 자동 단정하지 않고 확인 필요(PROPOSED)로 둔다.
  if (stmtLine.unitPriceBlank && !stmtLine.paymentTypeExplicit) {
    return {
      consumedPoQtyById,
      allocations: [
        {
          statementLineId: stmtLine.id,
          poLineId: null,
          statementQty: stmtLine.billedQty,
          conversionFactor: 1,
          poUnitQty: stmtLine.billedQty,
          poUnitPriceSnapshot: null,
          billedPoUnitPrice: stmtLine.billedUnitPrice,
          unitPriceMatched: false,
          allocatedSupplyAmount: stmtLine.billedSupplyAmount,
          status: "PROPOSED",
          matchScore: 0,
          reasons: ["BLANK_UNIT_PRICE"],
          explanation: "단가 공란 — 무상 여부 또는 단가 확인 필요",
        },
      ],
    };
  }

  // 1. 명시적 무상(FREE, 0 KRW): AUTO (0원, 발주 미연결)
  if (stmtLine.paymentType === "FREE" && stmtLine.billedSupplyAmount === 0n) {
    return {
      consumedPoQtyById,
      allocations: [
        {
          statementLineId: stmtLine.id,
          poLineId: null,
          statementQty: stmtLine.billedQty,
          conversionFactor: 1,
          poUnitQty: stmtLine.billedQty,
          poUnitPriceSnapshot: 0,
          billedPoUnitPrice: 0,
          unitPriceMatched: true,
          allocatedSupplyAmount: 0n,
          status: "AUTO",
          matchScore: 100,
          reasons: ["FREE_BUNDLED_ITEM"],
          explanation: "무상 동봉/서비스 품목 (공급가액 0원 자동 처리)",
        },
      ],
    };
  }

  // 2. 조각 1 #5: USAGE · PASS_THROUGH · GOODS는 발주 없음 오류가 아니라 "기준 금액 확인"으로 보낸다.
  if (isNonPoBasis(stmtLine.billingBasis)) {
    const top = candidates.find((c) => !c.isAlreadyClosed && !c.itemIdMismatch) ?? null;
    const reasons: AllocationReasonCode[] =
      stmtLine.billingBasis === "USAGE"
        ? ["USAGE_BASIS_CANDIDATE", "BASIS_AMOUNT_CHECK"]
        : ["BASIS_AMOUNT_CHECK"];
    return {
      consumedPoQtyById,
      allocations: [
        {
          statementLineId: stmtLine.id,
          poLineId: top?.poLine.id ?? null,
          statementQty: stmtLine.billedQty,
          conversionFactor: top?.conversionFactor ?? 1,
          poUnitQty: top?.poUnitQty ?? stmtLine.billedQty,
          poUnitPriceSnapshot: top?.poLine.unitPrice ?? null,
          billedPoUnitPrice: top?.billedPoUnitPrice ?? stmtLine.billedUnitPrice,
          unitPriceMatched: top ? top.unitPriceMatched : true,
          allocatedSupplyAmount: stmtLine.billedSupplyAmount,
          status: "PROPOSED",
          matchScore: top?.totalScore ?? 50,
          reasons,
          explanation: `${basisLabel(stmtLine.billingBasis)} 기준 금액 확인 — 증빙 대조 후 확정 필요`,
        },
      ],
    };
  }

  const openCandidates = candidates.filter((c) => !c.isAlreadyClosed);
  const closedCandidates = candidates.filter((c) => c.isAlreadyClosed);

  // 3. No open PO candidates at all
  if (openCandidates.length === 0) {
    if (closedCandidates.length > 0) {
      const closed = closedCandidates[0];
      return {
        consumedPoQtyById,
        allocations: [
          {
            statementLineId: stmtLine.id,
            poLineId: closed.poLine.id,
            statementQty: stmtLine.billedQty,
            conversionFactor: closed.conversionFactor,
            poUnitQty: closed.poUnitQty,
            poUnitPriceSnapshot: closed.poLine.unitPrice,
            billedPoUnitPrice: closed.billedPoUnitPrice,
            unitPriceMatched: closed.unitPriceMatched,
            allocatedSupplyAmount: stmtLine.billedSupplyAmount,
            status: "PROPOSED",
            matchScore: closed.totalScore,
            reasons: ["ALREADY_CLOSED_PO_REBILL"],
            explanation: `이미 마감된 발주(${closed.poLine.poNumber}${
              closed.poLine.sourceClosingTag ? ` / ${closed.poLine.sourceClosingTag}` : ""
            })와 중복·재청구 의심`,
          },
        ],
      };
    }

    return {
      consumedPoQtyById,
      allocations: [
        {
          statementLineId: stmtLine.id,
          poLineId: null,
          statementQty: stmtLine.billedQty,
          conversionFactor: 1,
          poUnitQty: stmtLine.billedQty,
          poUnitPriceSnapshot: null,
          billedPoUnitPrice: stmtLine.billedUnitPrice,
          unitPriceMatched: false,
          allocatedSupplyAmount: stmtLine.billedSupplyAmount,
          status: "PROPOSED",
          matchScore: 0,
          reasons: ["UNMATCHED_STATEMENT_LINE"],
          explanation: "일치하는 미마감 발주 품목행 없음 — 수동 연결 또는 신규 발주 확인 필요",
        },
      ],
    };
  }

  // If caller detected cross-line ambiguity (e.g. multiple statement lines competing for the same POs)
  if (forceAmbiguous) {
    const suggested = openCandidates[0];
    return {
      consumedPoQtyById,
      allocations: [
        {
          statementLineId: stmtLine.id,
          poLineId: suggested.poLine.id,
          statementQty: stmtLine.billedQty,
          conversionFactor: suggested.conversionFactor,
          poUnitQty: suggested.poUnitQty,
          poUnitPriceSnapshot: suggested.poLine.unitPrice,
          billedPoUnitPrice: suggested.billedPoUnitPrice,
          unitPriceMatched: suggested.unitPriceMatched,
          allocatedSupplyAmount: stmtLine.billedSupplyAmount,
          status: "PROPOSED",
          matchScore: suggested.totalScore,
          reasons: ["AMBIGUOUS_MULTIPLE_PO_LINES"],
          explanation: "동일 수량·단가 명세서/발주 복수 경합 — 담당자 직접 확인 필요",
        },
      ],
    };
  }

  // 4. Exactly ONE open PO candidate
  if (openCandidates.length === 1) {
    const c = openCandidates[0];

    // ADR-002 결정 4: 품목 기준정보가 서로 다르면 PROPOSED 강제
    if (c.itemIdMismatch) {
      return {
        consumedPoQtyById,
        allocations: [
          {
            statementLineId: stmtLine.id,
            poLineId: c.poLine.id,
            statementQty: stmtLine.billedQty,
            conversionFactor: c.conversionFactor,
            poUnitQty: c.poUnitQty,
            poUnitPriceSnapshot: c.poLine.unitPrice,
            billedPoUnitPrice: c.billedPoUnitPrice,
            unitPriceMatched: c.unitPriceMatched,
            allocatedSupplyAmount: stmtLine.billedSupplyAmount,
            status: "PROPOSED",
            matchScore: c.totalScore,
            reasons: ["ITEM_MASTER_MISMATCH"],
            explanation: "품목 기준정보(itemId) 불일치 — 담당자 확인 필요",
          },
        ],
      };
    }

    // ADR-001/ADR-002: 단가가 1원이라도 다르면 AUTO 금지
    if (!c.unitPriceMatched) {
      return {
        consumedPoQtyById,
        allocations: [
          {
            statementLineId: stmtLine.id,
            poLineId: c.poLine.id,
            statementQty: stmtLine.billedQty,
            conversionFactor: c.conversionFactor,
            poUnitQty: c.poUnitQty,
            poUnitPriceSnapshot: c.poLine.unitPrice,
            billedPoUnitPrice: c.billedPoUnitPrice,
            unitPriceMatched: false,
            allocatedSupplyAmount: stmtLine.billedSupplyAmount,
            status: "PROPOSED",
            matchScore: c.totalScore,
            reasons: ["UNIT_PRICE_MISMATCH"],
            explanation: `발주 단가(${c.poLine.unitPrice.toLocaleString()}원) vs 명세서 환산 단가(${c.billedPoUnitPrice.toLocaleString()}원) 불일치`,
          },
        ],
      };
    }

    // Exact remaining qty match -> AUTO
    if (Math.abs(c.poUnitQty - c.remainingPoQty) <= 0.0005) {
      consumedPoQtyById.set(c.poLine.id, c.poUnitQty);
      const reasons: AllocationReasonCode[] = [];
      if (c.unitConverted) reasons.push("UNIT_CONVERTED_MATCH");
      if (c.matchedByAlias) reasons.push("VENDOR_ALIAS_MATCH");
      if (c.matchedByQtyPriceOnly || c.itemMatchScore < 50) {
        reasons.push("QTY_PRICE_UNIQUE");
      } else if (!c.unitConverted) {
        reasons.push("EXACT_SINGLE_MATCH");
      }

      return {
        consumedPoQtyById,
        allocations: [
          {
            statementLineId: stmtLine.id,
            poLineId: c.poLine.id,
            statementQty: stmtLine.billedQty,
            conversionFactor: c.conversionFactor,
            poUnitQty: c.poUnitQty,
            poUnitPriceSnapshot: c.poLine.unitPrice,
            billedPoUnitPrice: c.billedPoUnitPrice,
            unitPriceMatched: true,
            allocatedSupplyAmount: stmtLine.billedSupplyAmount,
            status: "AUTO",
            matchScore: c.totalScore,
            reasons,
            explanation: c.unitConverted
              ? `단위 환산(${c.conversionFactor}:1) · 단가·수량 일치 자동 배분`
              : c.matchedByQtyPriceOnly
                ? `동일 업체 환산단가·수량 1:1 유일 일치 (${c.poLine.poNumber})`
                : `단일 미마감 발주(${c.poLine.poNumber}) 단가·수량 일치 자동 배분`,
          },
        ],
      };
    }

    // 조각 1 #3: 단가가 같고 청구량이 잔량 미만인 후보가 하나면 연결하되,
    // 남은 수량의 종료/유지를 고르기 전에는 확인 필요(PROPOSED)로 본다.
    if (c.poUnitQty < c.remainingPoQty - 0.0005) {
      const leftover = round6(c.remainingPoQty - c.poUnitQty);
      const reasons: AllocationReasonCode[] = ["REMAINING_QTY_DECISION_NEEDED"];
      if (c.unitConverted) reasons.push("UNIT_CONVERTED_MATCH");
      if (c.matchedByAlias) reasons.push("VENDOR_ALIAS_MATCH");
      return {
        consumedPoQtyById,
        allocations: [
          {
            statementLineId: stmtLine.id,
            poLineId: c.poLine.id,
            statementQty: stmtLine.billedQty,
            conversionFactor: c.conversionFactor,
            poUnitQty: c.poUnitQty,
            poUnitPriceSnapshot: c.poLine.unitPrice,
            billedPoUnitPrice: c.billedPoUnitPrice,
            unitPriceMatched: true,
            allocatedSupplyAmount: stmtLine.billedSupplyAmount,
            status: "PROPOSED",
            matchScore: c.totalScore,
            reasons,
            explanation: `발주 잔량 이하(${c.poUnitQty} / ${c.remainingPoQty} ${c.poLine.unit}) — 남은 ${leftover} ${c.poLine.unit} 종료 또는 유지 선택 필요`,
          },
        ],
      };
    }

    // 청구량 > 발주 잔량 (초과 청구) -> 담당자 확인(PROPOSED)
    return {
      consumedPoQtyById,
      allocations: [
        {
          statementLineId: stmtLine.id,
          poLineId: c.poLine.id,
          statementQty: stmtLine.billedQty,
          conversionFactor: c.conversionFactor,
          poUnitQty: c.poUnitQty,
          poUnitPriceSnapshot: c.poLine.unitPrice,
          billedPoUnitPrice: c.billedPoUnitPrice,
          unitPriceMatched: true,
          allocatedSupplyAmount: stmtLine.billedSupplyAmount,
          status: "PROPOSED",
          matchScore: c.totalScore,
          reasons: ["YIELD_OR_PARTIAL_VARIANCE"],
          explanation: `발주 잔량(${c.remainingPoQty.toLocaleString()} ${c.poLine.unit}) 대비 청구량(${c.poUnitQty.toLocaleString()} ${c.poLine.unit}) 초과 — 검토 필요`,
        },
      ],
    };
  }

  // 5. MULTIPLE open PO candidates exist
  const nonMismatchOpen = openCandidates.filter((c) => !c.itemIdMismatch);
  const priceMatchedOpen = nonMismatchOpen.filter((c) => c.unitPriceMatched);

  // If a single price-matched candidate has clearly stronger item/alias match (>= 80) while others are weak (< 50)
  const strongItemMatches = priceMatchedOpen.filter(
    (c) => c.itemMatchScore >= 80 || c.matchedByAlias
  );
  if (strongItemMatches.length === 1 && priceMatchedOpen.length > 1) {
    return decideAllocationsForStatementLine({
      stmtLine,
      candidates: [strongItemMatches[0]],
    });
  }

  // If multiple open POs can individually satisfy the full qty -> AMBIGUOUS -> PROPOSED
  const fullCapacityOpen = priceMatchedOpen.filter(
    (c) => c.poUnitQty <= c.remainingPoQty + 0.0005
  );
  if (fullCapacityOpen.length >= 2) {
    const suggested = fullCapacityOpen[0];
    return {
      consumedPoQtyById,
      allocations: [
        {
          statementLineId: stmtLine.id,
          poLineId: suggested.poLine.id,
          statementQty: stmtLine.billedQty,
          conversionFactor: suggested.conversionFactor,
          poUnitQty: suggested.poUnitQty,
          poUnitPriceSnapshot: suggested.poLine.unitPrice,
          billedPoUnitPrice: suggested.billedPoUnitPrice,
          unitPriceMatched: suggested.unitPriceMatched,
          allocatedSupplyAmount: stmtLine.billedSupplyAmount,
          status: "PROPOSED",
          matchScore: suggested.totalScore,
          reasons: ["AMBIGUOUS_MULTIPLE_PO_LINES"],
          explanation: `동일 조건 미마감 발주 ${fullCapacityOpen.length}건 경합 — 담당자 선택 필요`,
        },
      ],
    };
  }

  // If exactly ONE price-matched open PO can hold the full qty (and others are smaller)
  if (fullCapacityOpen.length === 1) {
    return decideAllocationsForStatementLine({
      stmtLine,
      candidates: [fullCapacityOpen[0]],
    });
  }

  // Otherwise, no single PO can hold the full statement quantity -> check deterministic FIFO multi-PO split!
  const itemMatchedPriceOpen = priceMatchedOpen.filter((c) => c.itemMatchScore > 0);
  if (itemMatchedPriceOpen.length >= 2) {
    const targetPoQty = itemMatchedPriceOpen[0].poUnitQty;
    const totalOpenPoQty = round6(
      itemMatchedPriceOpen.reduce((s, c) => s + c.remainingPoQty, 0)
    );

    if (totalOpenPoQty >= targetPoQty - 0.0005) {
      const isExactTotalMatch = Math.abs(totalOpenPoQty - targetPoQty) <= 0.0005;
      const status: "AUTO" | "PROPOSED" = isExactTotalMatch ? "AUTO" : "PROPOSED";
      const reasons: AllocationReasonCode[] = isExactTotalMatch
        ? ["EXACT_SPLIT_MATCH"]
        : ["EXACT_SPLIT_MATCH", "AMBIGUOUS_MULTIPLE_PO_LINES"];

      let remainingToAllocate = targetPoQty;
      let remainingSupply = stmtLine.billedSupplyAmount;
      const splits: GeneratedAllocation[] = [];

      for (let i = 0; i < itemMatchedPriceOpen.length && remainingToAllocate > 0.0005; i++) {
        const c = itemMatchedPriceOpen[i];
        const slicePoQty = round6(Math.min(c.remainingPoQty, remainingToAllocate));
        const sliceStmtQty = round6(slicePoQty * c.conversionFactor);
        remainingToAllocate = round6(remainingToAllocate - slicePoQty);

        const isLast = remainingToAllocate <= 0.0005;
        const sliceSupply = isLast
          ? remainingSupply
          : BigInt(Math.round(slicePoQty * c.poLine.unitPrice));
        remainingSupply -= sliceSupply;

        if (status === "AUTO") {
          consumedPoQtyById.set(c.poLine.id, slicePoQty);
        }

        splits.push({
          statementLineId: stmtLine.id,
          poLineId: c.poLine.id,
          statementQty: sliceStmtQty,
          conversionFactor: c.conversionFactor,
          poUnitQty: slicePoQty,
          poUnitPriceSnapshot: c.poLine.unitPrice,
          billedPoUnitPrice: c.billedPoUnitPrice,
          unitPriceMatched: true,
          allocatedSupplyAmount: sliceSupply,
          status,
          matchScore: c.totalScore,
          reasons,
          explanation: `명세서 1줄 → 복수 발주 FIFO 분할 배분 (${c.poLine.poNumber}: ${slicePoQty.toLocaleString()} ${c.poLine.unit})`,
        });
      }

      return { consumedPoQtyById, allocations: splits };
    }
  }

  // Fallback: propose against first open candidate
  const first = openCandidates[0];
  const reasons: AllocationReasonCode[] = ["AMBIGUOUS_MULTIPLE_PO_LINES"];
  if (first.itemIdMismatch) reasons.push("ITEM_MASTER_MISMATCH");
  if (!first.unitPriceMatched) reasons.push("UNIT_PRICE_MISMATCH");

  return {
    consumedPoQtyById,
    allocations: [
      {
        statementLineId: stmtLine.id,
        poLineId: first.poLine.id,
        statementQty: stmtLine.billedQty,
        conversionFactor: first.conversionFactor,
        poUnitQty: first.poUnitQty,
        poUnitPriceSnapshot: first.poLine.unitPrice,
        billedPoUnitPrice: first.billedPoUnitPrice,
        unitPriceMatched: first.unitPriceMatched,
        allocatedSupplyAmount: stmtLine.billedSupplyAmount,
        status: "PROPOSED",
        matchScore: first.totalScore,
        reasons,
        explanation: "복수 발주 후보 또는 잔량 부족 — 검토 필요",
      },
    ],
  };
}

/**
 * PURE BATCH ALLOCATOR (ADR-002 결정 4 + 조각 1 #1~#6):
 * Pass 0: Blank unit price, explicit FREE, non-PO billing bases (USAGE / PASS_THROUGH / GOODS)
 * Pass 1: Exact-quantity 1:1 unique matches first (respecting cross-line contention & itemId mismatch)
 * Pass 2: Multi-line split-delivery sum proposals (same vendor + item + unitPrice sum == open PO remaining)
 * Pass 3: Remaining lines (single-PO remainder choice, multi-PO FIFO, closed-PO rebill, price mismatch, unmatched)
 */
export function runAllocationBatch(params: {
  yearMonth: string;
  statementLines: AllocatableStatementLine[];
  poLines: AllocatablePoLine[];
  conversionRules?: UnitConversionRule[];
  vendorAliases?: VendorItemAliasEntry[];
}): {
  allocations: GeneratedAllocation[];
  poRemainingById: Map<string, number>;
} {
  const inFlightAllocatedByPoId = new Map<string, number>();
  const allocationsByStmtId = new Map<string, GeneratedAllocation[]>();
  const assignedStmtIds = new Set<string>();

  const recordDecision = (
    stmtId: string,
    decided: { consumedPoQtyById: Map<string, number>; allocations: GeneratedAllocation[] }
  ) => {
    for (const [poId, consumed] of decided.consumedPoQtyById.entries()) {
      const prev = inFlightAllocatedByPoId.get(poId) ?? 0;
      inFlightAllocatedByPoId.set(poId, round6(prev + consumed));
    }
    allocationsByStmtId.set(stmtId, decided.allocations);
    assignedStmtIds.add(stmtId);
  };

  // Pass 0: Blank unit price, explicit FREE, non-PO bases (USAGE / PASS_THROUGH / GOODS)
  for (const stmtLine of params.statementLines) {
    const isBlank = Boolean(stmtLine.unitPriceBlank && !stmtLine.paymentTypeExplicit);
    const isFree =
      !isBlank && stmtLine.paymentType === "FREE" && stmtLine.billedSupplyAmount === 0n;
    if (isBlank || isFree || isNonPoBasis(stmtLine.billingBasis)) {
      const candidates = scoreStatementLineCandidates({
        stmtLine,
        poLines: params.poLines,
        inFlightAllocatedByPoId,
        conversionRules: params.conversionRules,
        vendorAliases: params.vendorAliases,
      });
      const decided = decideAllocationsForStatementLine({ stmtLine, candidates });
      recordDecision(stmtLine.id, decided);
    }
  }

  // Pass 1: Exact-quantity 1:1 matches FIRST (iterative until no more unique exact matches)
  const ambiguousStmtIds = new Set<string>();
  let madeProgress = true;
  while (madeProgress) {
    madeProgress = false;
    const unassigned = params.statementLines.filter((s) => !assignedStmtIds.has(s.id));
    if (unassigned.length === 0) break;

    // Map each statement line to its exact-qty, price-matched, non-mismatch open PO candidates
    const exactCandidatesByStmt = new Map<string, AllocationCandidate[]>();
    const competingStmtsByPoId = new Map<string, Array<{ stmt: AllocatableStatementLine; cand: AllocationCandidate }>>();

    for (const stmt of unassigned) {
      const allCands = scoreStatementLineCandidates({
        stmtLine: stmt,
        poLines: params.poLines,
        inFlightAllocatedByPoId,
        conversionRules: params.conversionRules,
        vendorAliases: params.vendorAliases,
      });
      const exactOpen = allCands.filter(
        (c) =>
          !c.isAlreadyClosed &&
          !c.itemIdMismatch &&
          c.unitPriceMatched &&
          Math.abs(c.poUnitQty - c.remainingPoQty) <= 0.0005
      );
      if (exactOpen.length > 0) {
        exactCandidatesByStmt.set(stmt.id, exactOpen);
        for (const c of exactOpen) {
          const list = competingStmtsByPoId.get(c.poLine.id) ?? [];
          list.push({ stmt, cand: c });
          competingStmtsByPoId.set(c.poLine.id, list);
        }
      }
    }

    for (const stmt of unassigned) {
      if (assignedStmtIds.has(stmt.id)) continue;
      const exactOpen = exactCandidatesByStmt.get(stmt.id);
      if (!exactOpen || exactOpen.length === 0) continue;

      // Narrow down by strong item/alias match if multiple exact-qty POs exist
      let chosen: AllocationCandidate | null = null;
      if (exactOpen.length === 1) {
        chosen = exactOpen[0];
      } else {
        const strong = exactOpen.filter((c) => c.itemMatchScore >= 80 || c.matchedByAlias);
        if (strong.length === 1) {
          chosen = strong[0];
        }
      }
      if (!chosen) {
        ambiguousStmtIds.add(stmt.id);
        continue;
      }

      // Check if multiple unassigned statement lines compete for this same PO line
      const competitors = competingStmtsByPoId.get(chosen.poLine.id) ?? [];
      if (competitors.length > 1) {
        // Only allow winner if THIS statement line is the unique exact-name or alias match
        const exactNameWinners = competitors.filter(
          (x) => x.cand.exactNameMatch || x.cand.matchedByAlias
        );
        if (exactNameWinners.length === 1 && exactNameWinners[0].stmt.id === stmt.id) {
          // Unique exact-name/alias winner -> proceed!
        } else {
          // Ambiguous contention (e.g. multiple 봉합스티커 90,000 lines) -> NEVER AUTO
          for (const comp of competitors) {
            ambiguousStmtIds.add(comp.stmt.id);
          }
          continue;
        }
      }

      const decided = decideAllocationsForStatementLine({
        stmtLine: stmt,
        candidates: [chosen],
      });
      recordDecision(stmt.id, decided);
      madeProgress = true;
    }
  }

  // Pass 2: Split-delivery sum proposal (조각 1 #2)
  // Group remaining unassigned lines by (vendor, normalized itemName, unitPrice, unit)
  const remainingAfterExact = params.statementLines.filter(
    (s) => !assignedStmtIds.has(s.id) && !ambiguousStmtIds.has(s.id)
  );
  const splitGroups = new Map<string, AllocatableStatementLine[]>();
  for (const stmt of remainingAfterExact) {
    const key = [
      stmt.vendorId || normKey(stmt.vendorName),
      normKey(stmt.rawItemName || stmt.itemName),
      Math.round(stmt.billedUnitPrice * 100),
      normKey(stmt.unit),
    ].join("|");
    const list = splitGroups.get(key) ?? [];
    list.push(stmt);
    splitGroups.set(key, list);
  }

  for (const group of splitGroups.values()) {
    if (group.length < 2) continue;
    const sample = group[0];
    const sampleCands = scoreStatementLineCandidates({
      stmtLine: sample,
      poLines: params.poLines,
      inFlightAllocatedByPoId,
      conversionRules: params.conversionRules,
      vendorAliases: params.vendorAliases,
    });
    const openPriceMatched = sampleCands.filter(
      (c) => !c.isAlreadyClosed && !c.itemIdMismatch && c.unitPriceMatched
    );

    const matchedPos = openPriceMatched.filter((c) => {
      const sumPoQty = round6(
        group.reduce((s, line) => s + line.billedQty / c.conversionFactor, 0)
      );
      return Math.abs(sumPoQty - c.remainingPoQty) <= 0.0005;
    });

    if (matchedPos.length === 1) {
      const target = matchedPos[0];
      const totalGroupPoQty = round6(
        group.reduce((s, line) => s + line.billedQty / target.conversionFactor, 0)
      );
      for (const line of group) {
        const linePoQty = round6(line.billedQty / target.conversionFactor);
        recordDecision(line.id, {
          consumedPoQtyById: new Map(), // PROPOSED — do not consume until confirmed
          allocations: [
            {
              statementLineId: line.id,
              poLineId: target.poLine.id,
              statementQty: line.billedQty,
              conversionFactor: target.conversionFactor,
              poUnitQty: linePoQty,
              poUnitPriceSnapshot: target.poLine.unitPrice,
              billedPoUnitPrice: target.billedPoUnitPrice,
              unitPriceMatched: true,
              allocatedSupplyAmount: line.billedSupplyAmount,
              status: "PROPOSED",
              matchScore: target.totalScore,
              reasons: ["SPLIT_DELIVERY_PROPOSAL"],
              explanation: `분할 납품 합산 제안 (${group.length}건 합계 ${totalGroupPoQty.toLocaleString()} ${target.poLine.unit} = 발주 ${target.poLine.poNumber} 잔량)`,
            },
          ],
        });
      }
    }
  }

  // Pass 3: All remaining unassigned lines
  for (const stmtLine of params.statementLines) {
    if (assignedStmtIds.has(stmtLine.id)) continue;
    const candidates = scoreStatementLineCandidates({
      stmtLine,
      poLines: params.poLines,
      inFlightAllocatedByPoId,
      conversionRules: params.conversionRules,
      vendorAliases: params.vendorAliases,
    });
    const decided = decideAllocationsForStatementLine({
      stmtLine,
      candidates,
      forceAmbiguous: ambiguousStmtIds.has(stmtLine.id),
    });
    recordDecision(stmtLine.id, decided);
  }

  // Emit allocations in original statementLines order
  const allocations: GeneratedAllocation[] = [];
  for (const stmtLine of params.statementLines) {
    const list = allocationsByStmtId.get(stmtLine.id);
    if (list) allocations.push(...list);
  }

  const poRemainingById = new Map<string, number>();
  for (const po of params.poLines) {
    const inFlight = inFlightAllocatedByPoId.get(po.id) ?? 0;
    poRemainingById.set(
      po.id,
      computePoLineRemainingQty({
        orderQty: po.orderQty,
        confirmedAllocationsPoQty: po.priorConfirmedPoQty + inFlight,
        closedShortageQty: po.closedShortageQty,
      })
    );
  }

  return { allocations, poRemainingById };
}
