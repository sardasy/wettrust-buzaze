// 날짜 규칙은 모두 KST(UTC+9) 기준입니다. 서머타임이 없어 고정 오프셋으로 계산합니다.
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** KST 날짜 문자열 YYYY-MM-DD */
export function kstDate(d: Date): string {
  return new Date(d.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/** KST 월 YYYY-MM */
export function kstMonth(d: Date): string {
  return kstDate(d).slice(0, 7);
}

/** KST 날짜의 0시를 UTC Date로 */
export function kstMidnight(ymd: string): Date {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) - KST_OFFSET_MS);
}

export function addDays(ymd: string, days: number): string {
  const t = Date.parse(`${ymd}T00:00:00Z`) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

export function previousMonth(ym: string): string {
  const [y, m] = ym.split("-").map((s) => parseInt(s, 10));
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}
