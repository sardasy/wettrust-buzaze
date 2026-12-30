import { dec } from "../shared/decimal";

export type Exclusion = "CANCEL" | "DUPLICATE" | "CARRY" | "ZERO";

export function orderMonth(plannedDate: string | null, designatedMonth: string | null) {
  return designatedMonth ?? plannedDate?.slice(0, 7) ?? null;
}

export function visibleEntries(row: {
  plannedDate: string | null;
  designatedMonth: string | null;
  carriedTo: string | null;
  exclusion: string | null;
  qty: number | null;
  cancelled: boolean;
}, month: string | null): { exclusion: string | null }[] {
  const origin = orderMonth(row.plannedDate, row.designatedMonth);
  const exclusion = row.cancelled ? "CANCEL" : row.exclusion ?? (row.qty === 0 ? "ZERO" : null);
  if (month === origin) return [{ exclusion: exclusion ?? (row.carriedTo ? "CARRY" : null) }];
  if (month && month === row.carriedTo && !exclusion) return [{ exclusion: null }];
  return [];
}

export function shipmentState(qty: number | null, shipments: string[]) {
  if (shipments.length === 0) return "UNVERIFIED";
  const shipped = shipments.reduce((sum, value) => sum.plus(value), dec(0));
  return qty !== null && qty > 0 && shipped.gte(qty) ? "SHIPPED" : "PARTIAL";
}

export interface MonthlyEntry {
  id: string;
  orderLineId: string | null;
  orderNo: string | null;
  customerCode: string | null;
  customer: string;
  item: string;
  name: string;
  productionOrderId: string | null;
  qty: number | null;
  unit: string;
  plannedDate: string | null;
  designatedMonth: string | null;
  carriedTo: string | null;
  region: string;
  manufacturer: string;
  cancelled: boolean;
  exclusion: string | null;
  sourceRef: string | null;
  sourceMonth: string | null;
  review: string | null;
}

export function summarize(rows: MonthlyEntry[], expectedQty: number | null, month?: string | null) {
  const units: Record<string, { includedQty: number; excludedQty: number }> = Object.fromEntries(
    [...new Set(rows.map((row) => row.unit))].sort().map((unit) => [unit, { includedQty: 0, excludedQty: 0 }]),
  );
  for (const row of rows) {
    units[row.unit][row.exclusion ? "excludedQty" : "includedQty"] += row.qty ?? 0;
  }
  const sourceRows = rows.filter((row) => !month || row.sourceMonth === month);
  const sourceComparable = sourceRows.every((row) => row.unit === "개" && row.qty !== null);
  return {
    includedCount: rows.filter((row) => !row.exclusion).length,
    excludedCount: rows.filter((row) => row.exclusion).length,
    unresolvedCount: rows.filter((row) => !row.exclusion && (row.qty === null || !row.item)).length,
    units,
    expectedQty,
    difference: expectedQty !== null && sourceComparable
      ? sourceRows.reduce((total, row) => total + (row.qty ?? 0), 0) - expectedQty : null,
  };
}

export interface PotentialDuplicatePair {
  ledgerRowId: string;
  orderRowId: string;
  customer: string;
  item: string;
  ledgerQty: number | null;
  ledgerUnit: string;
  orderQty: number | null;
  orderUnit: string;
  orderNo: string | null;
  sourceRef: string | null;
}

const normCustomer = (value: string) =>
  value.replace(/주식회사|[㈜]|\(주\)|\s+/g, "").toLowerCase();

/**
 * 동일 집계월에서 미연결 수주대장 행(ledger:*)과 시스템 접수 주문 행(order:*)이
 * 같은 (업체, 품목)으로 동시에 정상 집계되는 이중 집계 후보를 탐지한다.
 */
export function findPotentialLedgerOrderDuplicates(
  rows: MonthlyEntry[]
): PotentialDuplicatePair[] {
  const active = rows.filter(
    (r) => !r.exclusion && !r.cancelled && r.qty !== 0 && Boolean(r.item)
  );
  const ledgerRows = active.filter((r) => Boolean(r.sourceRef) && !r.orderLineId);
  const orderRows = active.filter(
    (r) => r.id.startsWith("order:") && Boolean(r.orderLineId)
  );
  const pairs: PotentialDuplicatePair[] = [];
  for (const l of ledgerRows) {
    const lCust = normCustomer(l.customer);
    for (const o of orderRows) {
      if (o.item === l.item && normCustomer(o.customer) === lCust) {
        pairs.push({
          ledgerRowId: l.id,
          orderRowId: o.id,
          customer: l.customer,
          item: l.item,
          ledgerQty: l.qty,
          ledgerUnit: l.unit,
          orderQty: o.qty,
          orderUnit: o.unit,
          orderNo: o.orderNo,
          sourceRef: l.sourceRef,
        });
      }
    }
  }
  return pairs;
}
