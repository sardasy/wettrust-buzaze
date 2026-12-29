import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { displayAmountDiff } from "@/modules/m7/ecount-recon";
import { kstDateTime } from "@/modules/m7/shared/time";

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []);
}

describe("날짜는 한국 시간으로 보여 준다", () => {
  it("시각을 KST 분 단위로 바꾼다", () => {
    expect(kstDateTime("2026-12-28T23:05:59.000Z")).toBe("2026-12-29 08:05");
    expect(kstDateTime(new Date("2026-12-28T14:59:00Z"))).toBe("2026-12-28 23:59");
  });

  it("오늘 날짜를 UTC로 계산하는 코드가 없다 (오전 9시 전에 어제가 된다)", () => {
    const bad = sources("src").filter((f) => /new Date\(\)\s*\.toISOString\(\)\s*\.slice\(0, ?(7|10)\)/.test(readFileSync(f, "utf8")));
    expect(bad).toEqual([]);
  });

  it("저장된 시각을 UTC 그대로 잘라서 보여 주는 화면이 없다", () => {
    const bad = sources("src/components").filter((f) => /At\??\.slice\(0, ?(10|16)\)/.test(readFileSync(f, "utf8")));
    expect(bad).toEqual([]);
  });
});

describe("판매 대사 금액 차이", () => {
  const line = { status: "PARTIAL", amountDiff: 0n, expectedTotal: 1_100_000n, erpTotal: 1_091_200n } as const;
  it("수량이 부족하거나 넘쳐도 금액 차이를 계산한다", () => {
    expect(displayAmountDiff(line)).toBe(-8800n);
    expect(displayAmountDiff({ ...line, status: "OVER_REFLECTED", erpTotal: 1_108_800n })).toBe(8800n);
    expect(displayAmountDiff({ ...line, status: "MATCHED", erpTotal: 1_100_000n })).toBe(0n);
  });
  it("전표가 없으면 예상 금액 전체가 부족한 것으로 본다", () => {
    expect(displayAmountDiff({ ...line, status: "UNREFLECTED", erpTotal: null })).toBe(-1_100_000n);
  });
  it("비교할 금액이 없으면 0원이 아니라 비워 둔다", () => {
    expect(displayAmountDiff({ ...line, expectedTotal: null })).toBeNull();
    expect(displayAmountDiff({ ...line, erpTotal: null })).toBeNull();
    expect(displayAmountDiff({ ...line, status: "NOT_EXPORTED", expectedTotal: null, erpTotal: null })).toBeNull();
  });
  it("이미 계산해 저장한 차이는 그대로 쓴다", () => {
    expect(displayAmountDiff({ ...line, status: "AMOUNT_MISMATCH", amountDiff: -1n, expectedTotal: null })).toBe(-1n);
  });
});
