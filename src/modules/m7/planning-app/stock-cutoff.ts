// 창고별 재고 기준일(ADR-004). DB와 테스트용 메모리 저장소가 같은 규칙을 쓰도록 순수 함수로 둡니다.
import type { ConsumptionPosting, StockRow } from "../consumption";
import { isReflectedInStock, kstDate } from "../shared/time";

export interface StockSnapshot {
  id: string;
  fileSha256: string;
  takenAt: Date;
  /** 이 파일을 프로그램에 올린 시각 */
  uploadedAt?: Date;
  rows: StockRow[];
  /** 창고별 기준일과 그 수량이 처음 들어온 자료. 없으면(과거 자료) takenAt을 모든 창고에 씁니다. */
  warehouseAsOf?: WarehouseAsOf;
}

export type WarehouseAsOf = Record<string, { asOf: Date; importId: string; uploadedAt?: Date }>;

/** 창고별 기준일이 없던 과거 자료를 이어받을 때, 나머지 창고에 쓰는 키. */
export const ANY_WAREHOUSE = "*";

function cutoffOf(snapshot: StockSnapshot, warehouseCode: string) {
  if (!snapshot.warehouseAsOf) return { asOf: snapshot.takenAt, importId: snapshot.id, uploadedAt: snapshot.uploadedAt };
  return snapshot.warehouseAsOf[warehouseCode] ?? snapshot.warehouseAsOf[ANY_WAREHOUSE];
}

/** 그 창고 재고의 기준일(KST YYYY-MM-DD). 올린 적이 없으면 undefined. */
export function stockAsOf(snapshot: StockSnapshot | null, warehouseCode: string): string | undefined {
  const cutoff = snapshot && cutoffOf(snapshot, warehouseCode);
  return cutoff ? kstDate(cutoff.asOf) : undefined;
}

/** 이 자료가 그 창고의 재고를 직접 담고 있으면 기준일을, 이어받은 것이면 null을 돌려줍니다. */
export function ownStockAsOf(snapshot: StockSnapshot, warehouseCode: string): Date | null {
  const cutoff = cutoffOf(snapshot, warehouseCode);
  return cutoff?.importId === snapshot.id ? cutoff.asOf : null;
}

/**
 * 사급 차감이 그 창고의 재고 자료에 이미 들어 있는지. 거래일이 기준일보다 앞서더라도
 * ECOUNT로 내보내지 않았거나 재고를 올린 뒤에 내보낸 차감은 그 자료에 들어 있을 수 없습니다(ADR-004 보완).
 */
export function isDeductionInStock(
  posting: Pick<ConsumptionPosting, "warehouseCode" | "postingDate" | "status" | "exportedAt">,
  snapshot: StockSnapshot | null,
): boolean {
  if (posting.status === "PENDING_EXPORT") return false;
  const uploadedAt = snapshot && cutoffOf(snapshot, posting.warehouseCode)?.uploadedAt;
  if (posting.exportedAt && uploadedAt && posting.exportedAt > uploadedAt) return false;
  return isReflectedInStock(posting.postingDate, stockAsOf(snapshot, posting.warehouseCode));
}

export interface ComposedStock {
  /** 새 현재고. 파일의 모든 창고가 기존 자료보다 오래됐으면 null. */
  current: StockSnapshot | null;
  /** 기존보다 오래된 창고의 자료. 월말 재고대조용 이력으로만 보관합니다. */
  history: StockSnapshot | null;
  carriedRows: number;
  /** 더 새로운 자료가 있어 현재고에 반영하지 않은 창고 */
  olderWarehouses: string[];
}

/**
 * 올린 파일을 직전 현재고와 합칩니다. 창고마다 더 새로운 자료를 남깁니다(같은 날이면 나중에 올린 파일).
 * dated=false(파일에 날짜가 없음)이면 지금 시점의 재고로 보고 항상 반영합니다.
 */
export function composeStock(previous: StockSnapshot | null, input: StockSnapshot, warehouses: string[] | undefined, dated: boolean): ComposedStock {
  if (!warehouses) return { current: input, history: null, carriedRows: 0, olderWarehouses: [] };

  const isOlder = (wh: string) => {
    if (!dated || !previous) return false;
    const hasData = previous.warehouseAsOf?.[wh] || previous.rows.some((r) => r.warehouseCode === wh);
    const prev = stockAsOf(previous, wh);
    return Boolean(hasData && prev && kstDate(input.takenAt) < prev);
  };
  const olderWarehouses = warehouses.filter(isOlder);
  const older = new Set(olderWarehouses);
  const accepted = new Set(warehouses.filter((wh) => !older.has(wh)));
  const own = (codes: Iterable<string>, importId: string): WarehouseAsOf =>
    Object.fromEntries([...codes].map((wh) => [wh, { asOf: input.takenAt, importId, uploadedAt: input.uploadedAt }]));

  const historyId = accepted.size ? `${input.id}-history` : input.id;
  const history = older.size === 0 ? null : {
    ...input,
    id: historyId,
    fileSha256: accepted.size ? `${input.fileSha256}:history` : input.fileSha256,
    rows: input.rows.filter((r) => older.has(r.warehouseCode)),
    warehouseAsOf: own(older, historyId),
  };
  if (accepted.size === 0) return { current: null, history, carriedRows: 0, olderWarehouses };

  const carried = (previous?.rows ?? []).filter((r) => !accepted.has(r.warehouseCode));
  const inherited = previous ? previous.warehouseAsOf ?? { [ANY_WAREHOUSE]: { asOf: previous.takenAt, importId: previous.id, uploadedAt: previous.uploadedAt } } : {};
  // 최신 자료는 takenAt 순서로 고르므로, 이른 날짜의 파일이 더해져도 직전 자료보다 뒤에 오게 합니다.
  const takenAt = new Date(Math.max(input.takenAt.getTime(), (previous?.takenAt.getTime() ?? 0) + 1));
  return {
    current: {
      ...input,
      takenAt,
      rows: [...input.rows.filter((r) => accepted.has(r.warehouseCode)), ...carried],
      warehouseAsOf: { ...inherited, ...own(accepted, input.id) },
    },
    history,
    carriedRows: carried.length,
    olderWarehouses,
  };
}
