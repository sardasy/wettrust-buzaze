import { z } from "zod";

/**
 * Validates strict YYYY-MM-DD real calendar date (rejects 2026-13-45, 2026-02-30, etc.).
 */
export function isValidIsoDate(value: string): boolean {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Validates strict YYYY-MM month string (month 01..12).
 */
export function isValidYearMonth(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/**
 * Returns the exact UTC instant for the end of the given YYYY-MM month in KST (UTC+9).
 * e.g. "2026-11" -> 2026-11-30T23:59:59.999+09:00
 */
export function endOfKstMonth(yearMonth: string): Date {
  const [yStr, mStr] = yearMonth.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  // Day 0 of next month in UTC gives the last day of month `m`
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dd = String(lastDay).padStart(2, "0");
  return new Date(`${yearMonth}-${dd}T23:59:59.999+09:00`);
}

export const zodIsoDate = z
  .string()
  .refine(isValidIsoDate, "유효한 날짜(YYYY-MM-DD)가 아닙니다.");

export const zodOptionalIsoDate = z
  .string()
  .optional()
  .nullable()
  .refine(
    (v) => v === undefined || v === null || v === "" || isValidIsoDate(v),
    "유효한 날짜(YYYY-MM-DD)가 아닙니다."
  );
