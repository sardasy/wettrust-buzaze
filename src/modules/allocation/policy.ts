import {
  computePoLineRemainingQty,
  scoreStatementLineCandidates,
} from "./matcher";
import type {
  AllocatablePoLine,
  AllocatableStatementLine,
  AllocationCandidate,
  AllocationReasonCode,
  GeneratedAllocation,
  UnitConversionRule,
} from "./types";

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

/**
 * PURE POLICY FUNCTION:
 * Decides AUTO vs PROPOSED from pure candidate scores.
 * Rule 1: Only 100% deterministic matches become AUTO; everything else becomes PROPOSED for human review.
 */
export function decideAllocationsForStatementLine(params: {
  stmtLine: AllocatableStatementLine;
  candidates: AllocationCandidate[];
}): {
  allocations: GeneratedAllocation[];
  consumedPoQtyById: Map<string, number>;
} {
  const { stmtLine, candidates } = params;
  const consumedPoQtyById = new Map<string, number>();

  // 0. Free bundled items (0원 무상 동봉 패드 등)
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
          explanation: "무상(0원) 동봉 품목 자동 처리",
        },
      ],
    };
  }

  // 1. Vendor BillingBasis === USAGE (사용량/완제품 생산실적 기준 — 예: 씨엔엠테크)
  if (stmtLine.billingBasis === "USAGE") {
    const top = candidates[0] ?? null;
    const reasons: AllocationReasonCode[] = ["USAGE_BASIS_CANDIDATE"];
    if (top && !top.unitPriceMatched) {
      reasons.push("UNIT_PRICE_MISMATCH");
    }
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
          explanation: top
            ? `사용량(생산실적) 기준 거래처 — 기준 발주(${top.poLine.poNumber}) 단가 ${top.poLine.unitPrice.toLocaleString()}원 대비 검토 후 확정`
            : "사용량(생산실적) 기준 거래처 — 연결 발주 없음, 검토 후 확정",
        },
      ],
    };
  }

  // 2. DELIVERY & REBILL branches
  const openCandidates = candidates
    .filter((c) => !c.isAlreadyClosed)
    .sort((a, b) => {
      const d = a.poLine.orderDate.localeCompare(b.poLine.orderDate);
      return d !== 0 ? d : a.poLine.id.localeCompare(b.poLine.id);
    });
  const closedCandidates = candidates.filter((c) => c.isAlreadyClosed);

  // 2A. Zero open PO lines -> check prior-closed rebill (마이픽셀아트 사례) vs unmatched
  if (openCandidates.length === 0) {
    if (closedCandidates.length > 0) {
      const closed = closedCandidates[0];
      const reasons: AllocationReasonCode[] = ["ALREADY_CLOSED_PO_REBILL"];
      if (!closed.unitPriceMatched) {
        reasons.push("UNIT_PRICE_MISMATCH");
      }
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
            reasons,
            explanation: `이미 마감/소진된 발주(${closed.poLine.poNumber}${
              closed.poLine.sourceClosingTag ? ` · ${closed.poLine.sourceClosingTag}` : ""
            })와만 일치 — 재청구·중복 여부 검토 필요`,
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
          explanation: "대응하는 발주 줄을 찾을 수 없음 — 검토 필요",
        },
      ],
    };
  }

  // 2B. Exactly ONE open PO candidate
  if (openCandidates.length === 1) {
    const c = openCandidates[0];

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
            explanation: `발주 단가(${c.poLine.unitPrice.toLocaleString()}원) ≠ 명세서 환산 단가(${c.billedPoUnitPrice.toLocaleString()}원)`,
          },
        ],
      };
    }

    if (c.poUnitQty <= c.remainingPoQty + 0.0005) {
      const reasons: AllocationReasonCode[] = c.unitConverted
        ? ["UNIT_CONVERTED_MATCH", "EXACT_SINGLE_MATCH"]
        : ["EXACT_SINGLE_MATCH"];
      consumedPoQtyById.set(c.poLine.id, c.poUnitQty);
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
              ? `단위 환산(1${c.poLine.unit}=${c.conversionFactor}${stmtLine.unit}) 및 발주 단가 일치 자동 배분`
              : `단일 미마감 발주(${c.poLine.poNumber}) 단가·수량 일치 자동 배분`,
          },
        ],
      };
    }

    // Over-billed against single open PO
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
          explanation: `명세서 환산 수량(${c.poUnitQty}) > 발주 잔량(${c.remainingPoQty}) — 초과 납품/수율 검토 필요`,
        },
      ],
    };
  }

  // 2C. Multiple open PO candidates (2+)
  // Check if all open candidates have matching unit price and their exact total remaining equals billed qty (Deterministic Multi-PO Split!)
  const priceMatchedOpen = openCandidates.filter((c) => c.unitPriceMatched);
  const singleCapable = openCandidates.filter(
    (c) => c.remainingPoQty >= c.poUnitQty - 0.0005
  );

  // If 1 or more single POs could hold the entire quantity while multiple open POs exist -> AMBIGUOUS! Never guess!
  if (singleCapable.length >= 1) {
    const suggested = openCandidates[0];
    const reasons: AllocationReasonCode[] = ["AMBIGUOUS_MULTIPLE_PO_LINES"];
    if (!suggested.unitPriceMatched) reasons.push("UNIT_PRICE_MISMATCH");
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
          reasons,
          explanation: `동일 품목 미마감 발주 ${openCandidates.length}건 경합 — 담당자 선택 필요`,
        },
      ],
    };
  }

  // Otherwise, no single PO can hold the full statement quantity -> check deterministic FIFO multi-PO split!
  if (priceMatchedOpen.length >= 2) {
    const targetPoQty = priceMatchedOpen[0].poUnitQty;
    const totalOpenPoQty = round6(
      priceMatchedOpen.reduce((s, c) => s + c.remainingPoQty, 0)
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

      for (let i = 0; i < priceMatchedOpen.length && remainingToAllocate > 0.0005; i++) {
        const c = priceMatchedOpen[i];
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
 * PURE BATCH ALLOCATOR:
 * Runs candidate scoring + policy across all statement lines of a month.
 * Tracks in-flight remaining quantities consumed by AUTO allocations.
 */
export function runAllocationBatch(params: {
  yearMonth: string;
  statementLines: AllocatableStatementLine[];
  poLines: AllocatablePoLine[];
  conversionRules?: UnitConversionRule[];
}): {
  allocations: GeneratedAllocation[];
  poRemainingById: Map<string, number>;
} {
  const inFlightAllocatedByPoId = new Map<string, number>();
  const allocations: GeneratedAllocation[] = [];

  for (const stmtLine of params.statementLines) {
    const candidates = scoreStatementLineCandidates({
      stmtLine,
      poLines: params.poLines,
      inFlightAllocatedByPoId,
      conversionRules: params.conversionRules,
    });

    const decided = decideAllocationsForStatementLine({
      stmtLine,
      candidates,
    });

    for (const [poId, consumed] of decided.consumedPoQtyById.entries()) {
      const prev = inFlightAllocatedByPoId.get(poId) ?? 0;
      inFlightAllocatedByPoId.set(poId, round6(prev + consumed));
    }

    allocations.push(...decided.allocations);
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
