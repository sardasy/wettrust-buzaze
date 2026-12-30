// WT 사급 자재 발주 필요량(네팅). (자재, 보낼 곳)별, 납기 순서로 가용량을 배정합니다(A25·A26). 순수 함수.
import { Decimal, dec, decStr } from "../shared/decimal";
import { sha256, stableStringify } from "../shared/hash";
import { addDays, isReflectedInStock } from "../shared/time";
import { remainingRequirement } from "./requirement";
import type { RequirementLine } from "./snapshot";

export interface Demand {
  poLineId: string;
  manufacturerId: string; // 보낼 곳
  dueDate: string;
  status: "DRAFT" | "CONFIRMED" | "IN_PRODUCTION";
  orderQty: number;
  completedQty: number;
  lines: RequirementLine[];
}

export interface OpenTransfer {
  materialItemCode: string;
  fromWarehouseCode: string;
  toWarehouseCode: string;
  manufacturerId: string;
  qty: Decimal;
  expectedDate: string;
  status?: "PLANNED" | "EXPORTED" | "CONFIRMED";
}

export interface MrpInput {
  today: string;
  stockSnapshotId: string;
  /** 스냅숏 기준일(YYYY-MM-DD). 이보다 이전 날짜의 거래(postingDate < stockSnapshotAsOf)는 이중 차감하지 않음. */
  stockSnapshotAsOf?: string;
  /** 창고별 기준일(ADR-004). 있으면 stockSnapshotAsOf 대신 쓰고, 여기 없는 창고는 아무 거래도 반영되지 않은 것으로 봅니다. */
  stockAsOfByWarehouse?: Record<string, string>;
  warehouseOf: Record<string, string>; // manufacturerId → ECOUNT 창고
  /** 세종 보관창고 코드 (예: W-SJ). 지정 시 사용가능 재고에서 제조소로 이동 권고를 먼저 차감하고 잔여분만 신규 발주 권고. */
  storageWarehouseCode?: string;
  stock: { warehouseCode: string; itemCode: string; qty: Decimal; usable?: boolean }[];
  unpostedPostings: { warehouseCode: string; itemCode: string; qty: Decimal; postingDate?: string; /** 재고 자료에 들어 있는지. 없으면 창고 기준일로만 판단 */ inStock?: boolean }[]; // 스냅숏 이후 미반영 차감
  /** 입고 확인 수량(반품은 음수). 창고 기준일 이후 것만 재고에 더합니다. */
  receipts?: { warehouseCode: string; itemCode: string; qty: Decimal; receivedOn: string }[];
  openPurchases: {
    materialItemCode: string;
    manufacturerId: string;
    openQty: Decimal;
    expectedDate: string;
    rawDeliveryDate?: string | null;
    unreceivedAsOfDate?: string | null;
  }[];
  /** 이미 지시·내보내기 완료된 세종→제조소 진행중 창고이동 (재권고 방지 및 입고예정 반영) */
  openTransfers?: OpenTransfer[];
  params?: (materialItemCode: string, manufacturerId: string) => { leadTimeDays: number; minOrderQty: Decimal | null; orderMultiple: Decimal } | undefined;
  demands: Demand[];
}

export interface MrpLine {
  materialItemCode: string;
  manufacturerId: string;
  grossOpen: Decimal;
  projectedStock: Decimal; // 시작 가용량(음수 그대로 표시)
  openPurchase: Decimal;
  netRequirement: Decimal;
  /** 세종 보관창고 사용가능 재고 (구버전·보류 제외, 진행중 이동 차감 후) */
  sejongUsableQty: Decimal;
  /** 세종 → 해당 제조소 창고이동 권고 수량 */
  transferSuggestedQty: Decimal;
  /** 세종 이동 후 남는 신규 발주 권고 수량 (납품처 = 해당 제조소) */
  suggestedQty: Decimal;
  /** 확정 발주 수량 감소 등으로 이미 발주된 미입고 부자재가 잔여 소요를 초과하는 과잉 예정 수량 */
  excessQty: Decimal;
  excessPlanned: boolean;
  /** Q06 (GAP-01·02): 실재고 기준일 이전에 도착 예정이었으나 입고 귀속이 미확인되어 이중 차감 방지를 위해 제외한 수량 */
  unattributedOpenPurchase?: Decimal;
  /** Q06: 입고 귀속 불명 상태(자동 발주 채택 보류 대상) */
  attributionPending?: boolean;
  needDate: string | null;
  orderByDate: string | null;
  urgent: boolean;
}

export interface InfoLine {
  materialItemCode: string;
  manufacturerId: string;
  procurementType: "MANUFACTURER_TURNKEY" | "CUSTOMER_CONSIGNED";
  qty: Decimal;
  needDate: string;
}

export interface MrpResult {
  lines: MrpLine[];
  draftReference: { materialItemCode: string; manufacturerId: string; qty: Decimal }[];
  info: InfoLine[];
  inputHash: string;
  resultHash: string;
}

export const NEED_DATE_OFFSET_DAYS = 7;

const pairKey = (m: string, w: string) => `${m}\u0001${w}`;

function roundUpToMultiple(x: Decimal, mult: Decimal): Decimal {
  if (mult.lte(0)) return x;
  return x.div(mult).ceil().mul(mult);
}

export function runMrp(input: MrpInput): MrpResult {
  const asOf = (warehouseCode: string) => (input.stockAsOfByWarehouse ? input.stockAsOfByWarehouse[warehouseCode] : input.stockSnapshotAsOf);
  const demands = [...input.demands].sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.poLineId.localeCompare(b.poLineId));
  const perPair = new Map<string, { m: string; w: string; entries: { rem: Decimal; need: string }[] }>();
  const draftRef = new Map<string, Decimal>();
  const info = new Map<string, InfoLine>();

  for (const d of demands) {
    const need = addDays(d.dueDate, -NEED_DATE_OFFSET_DAYS);
    for (const l of d.lines) {
      const rem = remainingRequirement(l, d.orderQty, d.completedQty);
      if (rem.isZero()) continue;
      const k = pairKey(l.materialItemCode, d.manufacturerId);
      if (l.procurementType !== "WT_CONSIGNED") {
        const ik = `${k}\u0001${l.procurementType}\u0001${need}`;
        const cur = info.get(ik);
        info.set(ik, { materialItemCode: l.materialItemCode, manufacturerId: d.manufacturerId, procurementType: l.procurementType, qty: (cur?.qty ?? dec(0)).plus(rem), needDate: need });
        continue;
      }
      if (!l.tracked) continue; // 재고수량관리 제외(A21)는 네팅하지 않음
      if (d.status === "DRAFT") {
        draftRef.set(k, (draftRef.get(k) ?? dec(0)).plus(rem));
        continue;
      }
      const p = perPair.get(k) ?? { m: l.materialItemCode, w: d.manufacturerId, entries: [] };
      p.entries.push({ rem, need });
      perPair.set(k, p);
    }
  }

  const stockBy = new Map<string, Decimal>();
  const rawSnapshotStockBy = new Map<string, Decimal>();
  const sejongUsablePool = new Map<string, Decimal>();
  const storageWh = input.storageWarehouseCode?.trim() || null;
  const whToMfr = new Map(Object.entries(input.warehouseOf).map(([m, w]) => [w, m]));
  for (const s of input.stock) {
    if (storageWh && s.warehouseCode === storageWh) {
      // 구버전·보류 재고(usable === false)는 세종 이동 권고에서 제외
      if (s.usable !== false) {
        sejongUsablePool.set(s.itemCode, (sejongUsablePool.get(s.itemCode) ?? dec(0)).plus(s.qty));
      }
    }
    const mfr = whToMfr.get(s.warehouseCode);
    if (!mfr) continue;
    if (s.usable === false) continue;
    const k = pairKey(s.itemCode, mfr);
    stockBy.set(k, (stockBy.get(k) ?? dec(0)).plus(s.qty));
    rawSnapshotStockBy.set(k, (rawSnapshotStockBy.get(k) ?? dec(0)).plus(s.qty));
  }
  // 그 창고의 기준일 이전 거래는 이미 재고 자료에 들어 있으므로 다시 계산하지 않음
  const movements = [
    ...input.unpostedPostings.map((p) => ({ ...p, qty: p.qty.neg(), date: p.postingDate })),
    ...(input.receipts ?? []).map((r) => ({ ...r, date: r.receivedOn, inStock: undefined })),
  ];
  for (const s of movements) {
    if (s.inStock ?? isReflectedInStock(s.date, asOf(s.warehouseCode))) continue;
    if (storageWh && s.warehouseCode === storageWh) {
      sejongUsablePool.set(s.itemCode, (sejongUsablePool.get(s.itemCode) ?? dec(0)).plus(s.qty));
    }
    const mfr = whToMfr.get(s.warehouseCode);
    if (!mfr) continue;
    const k = pairKey(s.itemCode, mfr);
    stockBy.set(k, (stockBy.get(k) ?? dec(0)).plus(s.qty));
  }
  // 진행중(PLANNED/EXPORTED) 세종→제조소 창고이동은 세종 가용재고에서 선차감해 재권고 방지
  // 단, 이미 ECOUNT로 내보낸(EXPORTED) 이동은 창고 기준일 이전이면 그 창고 재고에 이미 반영된 것이다.
  // 보내는 창고(차감)와 받는 창고(입고예정)의 기준일이 다를 수 있어 각각 판단한다(ADR-004).
  const openTransfers = input.openTransfers ?? [];
  const transferReflectedAt = (t: OpenTransfer, warehouseCode: string) =>
    t.status === "EXPORTED" && isReflectedInStock(t.expectedDate, asOf(warehouseCode));
  for (const t of openTransfers) {
    if (storageWh && t.fromWarehouseCode === storageWh && !transferReflectedAt(t, t.fromWarehouseCode)) {
      sejongUsablePool.set(t.materialItemCode, (sejongUsablePool.get(t.materialItemCode) ?? dec(0)).minus(t.qty));
    }
  }
  for (const [code, q] of sejongUsablePool.entries()) {
    sejongUsablePool.set(code, Decimal.max(q, 0));
  }

  // 납기가 빠른 발주(최소 needDate)가 공유 세종 재고를 먼저 배정받도록 정렬
  const sortedPairs = [...perPair.entries()].sort(([ka, pa], [kb, pb]) => {
    const needA = pa.entries[0]?.need ?? "9999-12-31";
    const needB = pb.entries[0]?.need ?? "9999-12-31";
    return needA.localeCompare(needB) || ka.localeCompare(kb);
  });

  const lines: MrpLine[] = [];
  for (const [k, p] of sortedPairs) {
    const prm = input.params?.(p.m, p.w) ?? { leadTimeDays: 14, minOrderQty: null, orderMultiple: dec(1) };
    const targetWh = input.warehouseOf[p.w];
    const targetAsOf = targetWh ? asOf(targetWh) : undefined;
    const rawSnapshotQty = rawSnapshotStockBy.get(k) ?? dec(0);

    // Q06 (GAP-01·02): 실재고(>0) 기준일 이전에 납기가 도래했으나 실입고 귀속도 미입고 확인도 없는 발주는
    // 이미 실재고에 포함되어 있을 수 있으므로 예정 입고로 이중 합산하지 않고 귀속 보류 대상으로 분리한다.
    const allPairPos = input.openPurchases.filter((x) => x.materialItemCode === p.m && x.manufacturerId === p.w);
    let unattributedOpenPo = dec(0);
    const pos = allPairPos
      .filter((x) => {
        const isPreCutoffUnattributed = Boolean(
          targetAsOf &&
            x.rawDeliveryDate &&
            x.rawDeliveryDate <= targetAsOf &&
            rawSnapshotQty.gt(0) &&
            !(x.unreceivedAsOfDate && x.unreceivedAsOfDate >= targetAsOf)
        );
        if (isPreCutoffUnattributed) {
          unattributedOpenPo = unattributedOpenPo.plus(x.openQty);
          return false;
        }
        return true;
      })
      .sort((a, b) => a.expectedDate.localeCompare(b.expectedDate) || decStr(a.openQty).localeCompare(decStr(b.openQty)));
    const incomingTransfers = openTransfers
      .filter((t) => t.materialItemCode === p.m && t.manufacturerId === p.w && !transferReflectedAt(t, t.toWarehouseCode))
      .map((t) => ({ expectedDate: t.expectedDate, qty: t.qty }))
      .sort((a, b) => a.expectedDate.localeCompare(b.expectedDate));

    const projected = stockBy.get(k) ?? dec(0);
    let avail = Decimal.max(projected, 0); // 음수 가용은 0(ADR-M7-07)
    let poIdx = 0;
    let trIdx = 0;
    let gross = dec(0);
    let net = dec(0);
    let needDate: string | null = null;
    const isStorageTarget = Boolean(storageWh && input.warehouseOf[p.w] === storageWh);
    const sejongUsableBefore = !isStorageTarget && storageWh ? (sejongUsablePool.get(p.m) ?? dec(0)) : dec(0);

    // Step 1: Compute manufacturer-local shortage across demand dates (입고예정일 <= 생산시작일만 가용재고 포함)
    let totalTransfer = dec(0);
    let suggested = dec(0);
    let sejongAvail = sejongUsableBefore;

    for (const e of p.entries) {
      gross = gross.plus(e.rem);
      while (poIdx < pos.length && pos[poIdx].expectedDate <= e.need) avail = avail.plus(pos[poIdx++].openQty);
      while (
        trIdx < incomingTransfers.length &&
        (incomingTransfers[trIdx].expectedDate <= e.need ||
          incomingTransfers[trIdx].expectedDate <= input.today)
      ) {
        avail = avail.plus(incomingTransfers[trIdx++].qty);
      }
      const localShortage = Decimal.max(e.rem.minus(avail), 0);
      avail = Decimal.max(avail.minus(e.rem), 0);
      if (localShortage.gt(0)) {
        needDate ??= e.need;
        // Step 2: Fulfill shortage from Sejong usable stock FIRST (transfer recommendation)
        const transfer = !isStorageTarget && storageWh ? Decimal.min(localShortage, sejongAvail) : dec(0);
        sejongAvail = sejongAvail.minus(transfer);
        totalTransfer = totalTransfer.plus(transfer);

        // Step 3: Remaining shortage after Sejong transfer becomes net new purchase order recommendation
        const remainingShortage = Decimal.max(localShortage.minus(transfer), 0);
        net = net.plus(remainingShortage);
        if (remainingShortage.gt(0)) {
          const moq = prm.minOrderQty ?? dec(0);
          const sug = roundUpToMultiple(Decimal.max(remainingShortage, moq), prm.orderMultiple);
          avail = avail.plus(sug.minus(remainingShortage)); // 올림으로 남는 양은 다음 라인으로
          suggested = suggested.plus(sug);
        }
      }
    }

    if (!isStorageTarget && storageWh) {
      sejongUsablePool.set(p.m, sejongAvail);
    }

    const totalOpenPo = pos.reduce((s, x) => s.plus(x.openQty), dec(0));
    const excessQty = totalOpenPo.gt(0)
      ? Decimal.max(Decimal.max(projected, 0).plus(totalOpenPo).minus(gross), 0)
      : dec(0);
    const orderByDate = needDate ? addDays(needDate, -prm.leadTimeDays) : null;
    lines.push({
      materialItemCode: p.m,
      manufacturerId: p.w,
      grossOpen: gross,
      projectedStock: projected,
      openPurchase: totalOpenPo,
      netRequirement: net,
      sejongUsableQty: sejongUsableBefore,
      transferSuggestedQty: totalTransfer,
      suggestedQty: suggested,
      excessQty,
      excessPlanned: excessQty.gt(0),
      ...(unattributedOpenPo.gt(0)
        ? {
            unattributedOpenPurchase: unattributedOpenPo,
            attributionPending: true,
          }
        : {}),
      needDate,
      orderByDate,
      urgent: orderByDate !== null && orderByDate < input.today && (suggested.gt(0) || totalTransfer.gt(0)),
    });
  }
  lines.sort((a, b) => pairKey(a.materialItemCode, a.manufacturerId).localeCompare(pairKey(b.materialItemCode, b.manufacturerId)));

  const draftReference = [...draftRef.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, qty]) => {
    const [m, w] = k.split("\u0001");
    return { materialItemCode: m, manufacturerId: w, qty };
  });
  const infoLines = [...info.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v);

  const ser = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (v instanceof Decimal ? decStr(v, 3) : v)));
  const inputHash = sha256(stableStringify(ser({
    today: input.today, stockSnapshotId: input.stockSnapshotId, warehouseOf: input.warehouseOf,
    stock: [...input.stock].map(ser).sort((a: any, b: any) => (a.warehouseCode + a.itemCode).localeCompare(b.warehouseCode + b.itemCode)),
    unposted: [...input.unpostedPostings].map(ser).sort((a: any, b: any) => stableStringify(a).localeCompare(stableStringify(b))),
    stockAsOfByWarehouse: input.stockAsOfByWarehouse,
    receipts: input.receipts?.map(ser).sort((a: any, b: any) => stableStringify(a).localeCompare(stableStringify(b))),
    open: [...input.openPurchases].map(ser).sort((a: any, b: any) => stableStringify(a).localeCompare(stableStringify(b))),
    demands: demands.map((d) => ser({ ...d, lines: [...d.lines].sort((a, b) => a.materialItemCode.localeCompare(b.materialItemCode)).map((l) => ({ ...l, id: undefined })) })),
  })));
  const resultHash = sha256(stableStringify(ser({ lines, draftReference, info: infoLines })));
  return { lines, draftReference, info: infoLines, inputHash, resultHash };
}
