// WT 사급 자재 발주 필요량(네팅). (자재, 보낼 곳)별, 납기 순서로 가용량을 배정합니다(A25·A26). 순수 함수.
import { Decimal, dec, decStr } from "../shared/decimal";
import { sha256, stableStringify } from "../shared/hash";
import { addDays } from "../shared/time";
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

export interface MrpInput {
  today: string;
  stockSnapshotId: string;
  warehouseOf: Record<string, string>; // manufacturerId → ECOUNT 창고
  stock: { warehouseCode: string; itemCode: string; qty: Decimal }[];
  unpostedPostings: { warehouseCode: string; itemCode: string; qty: Decimal }[]; // 스냅숏 이후 미반영 차감
  openPurchases: { materialItemCode: string; manufacturerId: string; openQty: Decimal; expectedDate: string }[];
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
  suggestedQty: Decimal;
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
  const whToMfr = new Map(Object.entries(input.warehouseOf).map(([m, w]) => [w, m]));
  for (const s of input.stock) {
    const mfr = whToMfr.get(s.warehouseCode);
    if (!mfr) continue;
    const k = pairKey(s.itemCode, mfr);
    stockBy.set(k, (stockBy.get(k) ?? dec(0)).plus(s.qty));
  }
  for (const s of input.unpostedPostings) {
    const mfr = whToMfr.get(s.warehouseCode);
    if (!mfr) continue;
    const k = pairKey(s.itemCode, mfr);
    stockBy.set(k, (stockBy.get(k) ?? dec(0)).minus(s.qty));
  }

  const lines: MrpLine[] = [];
  for (const [k, p] of [...perPair.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const prm = input.params?.(p.m, p.w) ?? { leadTimeDays: 14, minOrderQty: null, orderMultiple: dec(1) };
    const pos = input.openPurchases
      .filter((x) => x.materialItemCode === p.m && x.manufacturerId === p.w)
      .sort((a, b) => a.expectedDate.localeCompare(b.expectedDate) || decStr(a.openQty).localeCompare(decStr(b.openQty)));
    const projected = stockBy.get(k) ?? dec(0);
    let avail = Decimal.max(projected, 0); // 음수 가용은 0(ADR-M7-07)
    let poIdx = 0;
    let gross = dec(0);
    let net = dec(0);
    let suggested = dec(0);
    let needDate: string | null = null;
    for (const e of p.entries) {
      gross = gross.plus(e.rem);
      while (poIdx < pos.length && pos[poIdx].expectedDate <= e.need) avail = avail.plus(pos[poIdx++].openQty);
      const shortage = Decimal.max(e.rem.minus(avail), 0);
      avail = Decimal.max(avail.minus(e.rem), 0);
      if (shortage.gt(0)) {
        const moq = prm.minOrderQty ?? dec(0);
        const sug = roundUpToMultiple(Decimal.max(shortage, moq), prm.orderMultiple);
        avail = avail.plus(sug.minus(shortage)); // 올림으로 남는 양은 다음 라인으로
        net = net.plus(shortage);
        suggested = suggested.plus(sug);
        needDate ??= e.need;
      }
    }
    const orderByDate = needDate ? addDays(needDate, -prm.leadTimeDays) : null;
    lines.push({
      materialItemCode: p.m, manufacturerId: p.w, grossOpen: gross, projectedStock: projected,
      openPurchase: pos.reduce((s, x) => s.plus(x.openQty), dec(0)), netRequirement: net, suggestedQty: suggested,
      needDate, orderByDate, urgent: orderByDate !== null && orderByDate < input.today,
    });
  }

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
    open: [...input.openPurchases].map(ser).sort((a: any, b: any) => stableStringify(a).localeCompare(stableStringify(b))),
    demands: demands.map((d) => ser({ ...d, lines: [...d.lines].sort((a, b) => a.materialItemCode.localeCompare(b.materialItemCode)).map((l) => ({ ...l, id: undefined })) })),
  })));
  const resultHash = sha256(stableStringify(ser({ lines, draftReference, info: infoLines })));
  return { lines, draftReference, info: infoLines, inputHash, resultHash };
}
