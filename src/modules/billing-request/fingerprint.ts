import { createHash } from "node:crypto";

export interface VendorBillingLineFingerprintInput {
  statementLineId: string;
  rawItemName: string;
  billedQty: string;
  billedUnitPrice: string;
  billedSupplyAmount: bigint;
  billedVatAmount: bigint;
  taxType: string;
  paymentType: string;
  unitPriceBlank: boolean;
  allocations: Array<{
    poLineId: string | null;
    status: string;
    allocatedSupplyAmount: bigint;
    remainingQtyAction: string | null;
  }>;
}

/**
 * 조각 3 #5 & Q04:
 * 발행 요청 당시 해당 업체·월의 명세서 줄과 배분 확정 상태를 결정론적 해시로 고정한다.
 * 이후 배분이나 명세서 금액이 1원이라도 바뀌거나 줄이 추가·삭제·상태 변경되면 즉시 감지한다.
 */
export function computeVendorBillingFingerprint(
  lines: VendorBillingLineFingerprintInput[]
): string {
  const canonical = [...lines]
    .sort((a, b) => (a.statementLineId < b.statementLineId ? -1 : a.statementLineId > b.statementLineId ? 1 : 0))
    .map((l) => {
      const allocPart = [...l.allocations]
        .sort((x, y) => String(x.poLineId ?? "").localeCompare(String(y.poLineId ?? "")))
        .map(
          (a) =>
            `${a.poLineId ?? "NONE"}:${a.status}:${a.allocatedSupplyAmount.toString()}:${a.remainingQtyAction ?? ""}`
        )
        .join(",");
      return [
        l.statementLineId,
        l.rawItemName.trim(),
        l.billedQty,
        l.billedUnitPrice,
        l.billedSupplyAmount.toString(),
        l.billedVatAmount.toString(),
        l.taxType,
        l.paymentType,
        l.unitPriceBlank ? "BLANK" : "SET",
        `[${allocPart}]`,
      ].join("|");
    })
    .join("\n");

  return createHash("sha256").update(canonical).digest("hex");
}
