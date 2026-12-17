// 구매(purchasing) 슬라이스가 아직 없으므로 미입고 발주는 포트로만 받습니다. 의존 방향: purchasing 어댑터 → 이 인터페이스.
import type { Decimal } from "../shared/decimal";

export interface OpenPurchasePort {
  /** WT 사급 자재 중 아직 제조소에 도착하지 않은 발주(보낼 곳 = 제조소). */
  listOpen(): Promise<{ materialItemCode: string; manufacturerId: string; openQty: Decimal; expectedDate: string }[]>;
}

export const NO_OPEN_PURCHASES: OpenPurchasePort = { listOpen: async () => [] };
