import { createHash } from "node:crypto";

export interface StatementFingerprintInput {
  vendorId?: string | null;
  vendorNameRaw: string;
  itemId?: string | null;
  rawItemName: string;
  unit: string;
  billedQty: number;
  billedUnitPrice: number;
  billedSupplyAmount: bigint;
  paymentType: string;
  unitPriceBlank?: boolean;
  paymentTypeExplicit?: boolean;
}

function round6(n: number): string {
  return (Math.round(n * 1_000_000) / 1_000_000).toFixed(6);
}

function round2(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2);
}

export function normalizeAliasKey(name: string): string {
  return name.replace(/\s+/g, "").toLowerCase().trim();
}

export function computeStatementLineFingerprint(
  line: StatementFingerprintInput
): string {
  const payload = [
    line.vendorId ?? `RAW:${normalizeAliasKey(line.vendorNameRaw)}`,
    line.itemId ?? "",
    normalizeAliasKey(line.rawItemName),
    line.unit.trim().toLowerCase(),
    round6(line.billedQty),
    round2(line.billedUnitPrice),
    line.billedSupplyAmount.toString(),
    line.paymentType,
    line.unitPriceBlank ? "1" : "0",
    line.paymentTypeExplicit ? "1" : "0",
  ].join("|");

  return createHash("sha256").update(payload).digest("hex");
}
