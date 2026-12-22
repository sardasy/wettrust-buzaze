export function filterProductionScheduleOrders<T extends { manufacturer: { id: string } }>(
  orders: readonly T[],
  manufacturerId: string,
) {
  return manufacturerId ? orders.filter((order) => order.manufacturer.id === manufacturerId) : orders;
}

export function filterCustomerOrders<T extends { orderNo: string; status: string }>(
  orders: readonly T[],
  status: string,
  orderNumberQuery: string,
) {
  const query = orderNumberQuery.trim().toLowerCase();
  return orders.filter((order) =>
    (status === "ALL" || order.status === status) && order.orderNo.toLowerCase().includes(query)
  );
}
