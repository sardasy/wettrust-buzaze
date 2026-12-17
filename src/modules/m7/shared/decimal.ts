// 수량 계산은 모두 decimal.js(Prisma Decimal과 같은 라이브러리)로 합니다. JS number 산술 금지(FF-23).
import DecimalJs from "decimal.js";

export const Decimal = DecimalJs.clone({ precision: 40, rounding: DecimalJs.ROUND_HALF_UP });
export type Decimal = InstanceType<typeof Decimal>;
export type DecimalLike = Decimal | string | number;

export function dec(v: DecimalLike): Decimal {
  return new Decimal(v);
}

/** 고정 자릿수 문자열(해시·스냅숏 비교용). */
export function decStr(v: Decimal, dp = 6): string {
  return v.toDecimalPlaces(dp, Decimal.ROUND_HALF_UP).toFixed(dp);
}
