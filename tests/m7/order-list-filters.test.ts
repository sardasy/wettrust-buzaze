import { describe, expect, it } from "vitest";
import { filterCustomerOrders, filterProductionScheduleOrders } from "@/components/views/order-filters";

describe("production schedule manufacturer filter", () => {
  const orders = [
    { manufacturer: { id: "NN", name: "동일 이름" }, orderNo: "PO-1", lines: [{ dueDate: "2026-12-18", completedQty: 30, orderQty: 120 }] },
    { manufacturer: { id: "DIA", name: "동일 이름" }, orderNo: "PO-2", lines: [{ dueDate: "2026-12-19", completedQty: 0, orderQty: 80 }] },
    { manufacturer: { id: "NN", name: "동일 이름" }, orderNo: "PO-3", lines: [] },
  ];

  it("uses the manufacturer ID and keeps original order and line data", () => {
    const filtered = filterProductionScheduleOrders(orders, "NN");
    expect(filtered).toEqual([orders[0], orders[2]]);
    expect(filtered[0]).toBe(orders[0]);
  });

  it("shows every order with no filter and no orders for an unavailable manufacturer", () => {
    expect(filterProductionScheduleOrders(orders, "")).toEqual(orders);
    expect(filterProductionScheduleOrders(orders, "missing")).toEqual([]);
  });
});

describe("customer order number search", () => {
  const orders = [
    { orderNo: "NOV-001", status: "CONVERTED", productionOrder: { orderNo: "PROD-1" } },
    { orderNo: "nov-002", status: "RECEIVED", productionOrder: null },
    { orderNo: "OTHER-003", status: "CANCELLED", productionOrder: null },
  ];

  it("matches the customer order number in part or in full, ignoring casing and surrounding whitespace", () => {
    expect(filterCustomerOrders(orders, "ALL", "  NOV-00  ")).toEqual(orders.slice(0, 2));
    expect(filterCustomerOrders(orders, "ALL", "nov-001")).toEqual([orders[0]]);
    expect(filterCustomerOrders(orders, "ALL", "PROD-1")).toEqual([]);
  });

  it("intersects the search with the status filter and keeps the linked production order", () => {
    expect(filterCustomerOrders(orders, "CONVERTED", "nov")).toEqual([orders[0]]);
    expect(filterCustomerOrders(orders, "CONVERTED", "nov-002")).toEqual([]);
  });

  it("restores the status-filtered list when the search is cleared", () => {
    expect(filterCustomerOrders(orders, "RECEIVED", "  ")).toEqual([orders[1]]);
    expect(filterCustomerOrders(orders, "ALL", "")).toEqual(orders);
  });
});
