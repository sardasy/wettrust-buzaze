import { describe, expect, it } from "vitest";
import { orderMonth, shipmentState, visibleEntries } from "@/modules/m7/monthly-orders";

describe("월별 수주 업무 규칙", () => {
  it("출고예정월보다 지정월을 우선하고 미지정은 그대로 둔다", () => {
    expect(orderMonth("2026-12-30", "2027-01")).toBe("2027-01");
    expect(orderMonth("2026-12-30", null)).toBe("2026-12");
    expect(orderMonth(null, null)).toBeNull();
  });

  it("이월 원월과 대상월을 각각 한 번만 표시한다", () => {
    const order = { plannedDate: "2026-12-25", designatedMonth: null, carriedTo: "2027-01", exclusion: null, qty: 50, cancelled: false };
    expect(visibleEntries(order, "2026-12")).toEqual([{ exclusion: "CARRY" }]);
    expect(visibleEntries(order, "2027-01")).toEqual([{ exclusion: null }]);
    expect(visibleEntries({ ...order, cancelled: true }, "2027-01")).toEqual([]);
  });

  it("마감 정보 없이 연결된 출고 수량으로만 출고 상태를 정한다", () => {
    expect(shipmentState(100, [])).toBe("UNVERIFIED");
    expect(shipmentState(100, ["40.1"])).toBe("PARTIAL");
    expect(shipmentState(100, ["40.1", "59.9"])).toBe("SHIPPED");
  });
});
