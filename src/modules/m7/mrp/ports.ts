// 구매(purchasing) 슬라이스가 아직 없으므로 미입고 발주는 포트로만 받습니다. 의존 방향: purchasing 어댑터 → 이 인터페이스.
import type { Decimal } from "../shared/decimal";

export interface OpenPurchaseItem {
  materialItemCode: string;
  manufacturerId: string;
  openQty: Decimal;
  expectedDate: string;
  /** 발주서상 실제 납기요청일(재고 기준일 이전 도착·미귀속 의심 판별용, Q06) */
  rawDeliveryDate?: string | null;
  /** 담당자가 해당 기준일 현재 아직 실입고되지 않았음을 확인한 날짜 */
  unreceivedAsOfDate?: string | null;
}

export interface OpenPurchasePort {
  /** WT 사급 자재 중 아직 제조소에 도착하지 않은 발주(보낼 곳 = 제조소). */
  listOpen(): Promise<OpenPurchaseItem[]>;
  /** 입고 확인된 수량(반품은 음수, 재고 단위). 재고 기준일 이후 것만 예상재고에 더합니다(ADR-004). */
  listReceipts?(): Promise<{ materialItemCode: string; manufacturerId: string; qty: Decimal; receivedOn: string }[]>;
}

export const NO_OPEN_PURCHASES: OpenPurchasePort = { listOpen: async () => [] };
