/**
 * Business registration number & vendor name normalization helpers.
 */

export function normalizeBizNoDigits(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.replace(/\D/g, "");
}

export function formatBizNo(raw: string | null | undefined): string {
  const digits = normalizeBizNoDigits(raw);
  if (digits.length !== 10) return (raw ?? "").trim();
  return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
}

export function normalizeVendorName(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/\r?\n/g, "")
    .replace(/[\u3000\s]+/g, "")
    .replace(/\(주\)|（주）|㈜|주식회사/g, "")
    .replace(/소계$/g, "")
    .trim()
    .toLowerCase();
}
