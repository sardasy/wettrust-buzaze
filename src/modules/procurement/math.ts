import type { ReceiptType, TaxType } from "@prisma/client";

const QTY_SCALE = 1_000n; // 3 decimal places (e.g. 7.700 R/L, 6.600 R/L)
const PRICE_SCALE = 100n; // 2 decimal places (e.g. 34.50 KRW)
const COMBINED_SCALE = QTY_SCALE * PRICE_SCALE; // 100,000

function roundDivHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (numerator === 0n) return 0n;
  const negative = numerator < 0n;
  const absNum = negative ? -numerator : numerator;
  const rounded = (absNum + denominator / 2n) / denominator;
  return negative ? -rounded : rounded;
}

/**
 * Exact integer-scaled calculation for supply, VAT, and total in KRW won.
 * Guarantees 0 KRW rounding drift for decimal quantities (R/L, KG) and decimal unit prices.
 */
export function calculateLineAmounts(params: {
  netQty: number;
  unitPrice: number;
  taxType: TaxType;
}): {
  supplyAmount: bigint;
  vatAmount: bigint;
  totalAmount: bigint;
} {
  const scaledQty = BigInt(Math.round(params.netQty * Number(QTY_SCALE)));
  const scaledPrice = BigInt(Math.round(params.unitPrice * Number(PRICE_SCALE)));

  const supplyAmount = roundDivHalfUp(scaledQty * scaledPrice, COMBINED_SCALE);
  const vatAmount =
    params.taxType === "ZERO_RATED" || params.taxType === "EXEMPT"
      ? 0n
      : roundDivHalfUp(supplyAmount, 10n);
  const totalAmount = supplyAmount + vatAmount;

  return { supplyAmount, vatAmount, totalAmount };
}

export function computeLineReceiptProgress(params: {
  orderQty: number;
  receipts: { type: ReceiptType; quantity: number; status: string }[];
}): {
  receivedGrossQty: number;
  returnedQty: number;
  receivedNetQty: number;
  remainingQty: number;
} {
  let receivedMilli = 0;
  let returnedMilli = 0;

  for (const r of params.receipts) {
    if (r.status !== "CONFIRMED") continue;
    const m = Math.round(r.quantity * 1000);
    if (r.type === "RECEIPT") {
      receivedMilli += m;
    } else if (r.type === "RETURN") {
      returnedMilli += m;
    }
  }

  const orderMilli = Math.round(params.orderQty * 1000);
  const netMilli = receivedMilli - returnedMilli;
  const remainingMilli = orderMilli - netMilli;

  return {
    receivedGrossQty: receivedMilli / 1000,
    returnedQty: returnedMilli / 1000,
    receivedNetQty: netMilli / 1000,
    remainingQty: remainingMilli / 1000,
  };
}

export function buildBaseConfirmationNo(
  yearMonth: string,
  vendorCode: string
): string {
  const ym = yearMonth.replace("-", "");
  const cleanCode = vendorCode.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return `WT-${ym}-${cleanCode}`;
}

export function buildRevisionConfirmationNo(
  baseNo: string,
  revision: number
): string {
  if (revision <= 0) return baseNo;
  return `${baseNo}-R${revision}`;
}
