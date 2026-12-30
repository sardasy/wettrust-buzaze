import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { NEED_DATE_OFFSET_DAYS, type OpenPurchasePort } from "../../mrp";
import type { Decimal } from "../../shared/decimal";
import { dec } from "../../shared/decimal";
import { addDays } from "../../shared/time";

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** 입고 확인 수량만 뺀 잔량(구매 단위). 명세서 배분은 빼지 않습니다. */
function openQtyOf(line: { orderQty: { toString(): string }; receipts: { type: string; quantity: { toString(): string } }[] }): Decimal {
  return line.receipts.reduce(
    (left, r) => (r.type === "RETURN" ? left.plus(r.quantity.toString()) : left.minus(r.quantity.toString())),
    dec(line.orderQty.toString()),
  );
}

function normName(s: string): string {
  return s
    .replace(/주식회사|\(주\)|㈜|\s+/g, "")
    .trim()
    .toLowerCase();
}

/**
 * Phase 3 핵심 도메인 규칙:
 * "사급 미입고 잔량은 명세서 배분 수량(Allocation)이 아니라 세종 입고 확인 수량(Receipt)으로 뺀다."
 *
 * WT 사급(isConsigned = true) 부자재 발주 중 아직 제조소에 입고 확인되지 않은 잔량을
 * M7 MRP 네팅 엔진(OpenPurchasePort)에 공급합니다.
 */
export class PrismaOpenPurchasePort implements OpenPurchasePort {
  constructor(private readonly db: Prisma.TransactionClient = prisma) {}

  /** 사급 발주 라인마다 자재 코드와 보낼 제조소를 붙입니다. 둘 중 하나라도 모르면 뺍니다. */
  private async consignedLines(where: Prisma.PurchaseOrderLineWhereInput) {
    const [poLines, manufacturers, items] = await Promise.all([
      this.db.purchaseOrderLine.findMany({
        where: {
          isConsigned: true,
          ...where,
        },
        include: {
          order: { include: { vendor: { select: { name: true } } } },
          // ONLY confirmed warehouse receipts (세종 입고 확인 수량) — NEVER Allocation!
          receipts: {
            where: { status: "CONFIRMED" },
          },
        },
        orderBy: { order: { requestedDeliveryDate: "asc" } },
      }),
      this.db.manufacturer.findMany({ where: { active: true } }),
      this.db.item.findMany({
        select: { id: true, ecountCode: true, ecountItemCode: true },
      }),
    ]);

    const itemCodeById = new Map<string, string>();
    for (const it of items) {
      const code = (it.ecountCode ?? it.ecountItemCode ?? "").trim();
      if (code) itemCodeById.set(it.id, code);
    }

    const manufacturerById = new Map(manufacturers.map((m) => [m.id, m]));
    return poLines.flatMap((line) => {
      const materialItemCode = line.itemId ? itemCodeById.get(line.itemId) : undefined;
      if (!materialItemCode) return [];

      const locNorm = normName(line.deliveryLocation || line.order.deliveryLocation || "");
      const mfr = line.manufacturerId ? manufacturerById.get(line.manufacturerId) : manufacturers.find(
        (m) =>
          m.code.toLowerCase() === locNorm ||
          normName(m.name) === locNorm ||
          (locNorm.length >= 2 &&
            (normName(m.name).includes(locNorm) || locNorm.includes(normName(m.name))))
      );
      return mfr ? [{ line, materialItemCode, manufacturerId: mfr.id }] : [];
    });
  }

  async listOpen() {
    const result: {
      materialItemCode: string;
      manufacturerId: string;
      openQty: Decimal;
      expectedDate: string;
      rawDeliveryDate: string | null;
      unreceivedAsOfDate: string | null;
    }[] = [];
    const lines = await this.consignedLines({ order: { status: { not: "CANCELLED" } } });
    // MRP 권고를 전환한 발주는 실제 납기가 필요일보다 늦어도 그 소요를 위해 이미 낸 것이다.
    // 실제 납기로만 보면 같은 수량을 또 권고하므로, 권고 당시 필요일에 맞춘 공급으로 본다.
    const adoptions = await this.db.suggestionAdoption.findMany({ where: { purchaseOrderLineId: { in: lines.map((l) => l.line.id) } } });
    const runLines = await this.db.mrpRunLine.findMany({
      where: { id: { in: adoptions.map((a) => a.mrpRunLineId) } },
      select: { id: true, needDate: true, run: { select: { runAt: true } } },
    });
    const needByRunLine = new Map(runLines.map((r) => [r.id, r.needDate?.toISOString().slice(0, 10)]));
    const runAtByRunLine = new Map(runLines.map((r) => [r.id, r.run.runAt]));
    const needByPoLine = new Map(adoptions.map((a) => [a.purchaseOrderLineId, needByRunLine.get(a.mrpRunLineId)]));
    const runAtByPoLine = new Map(adoptions.map((a) => [a.purchaseOrderLineId, runAtByRunLine.get(a.mrpRunLineId)]));
    const adoptedAt = new Map(adoptions.map((a) => [a.purchaseOrderLineId, a.adoptedAt]));
    const pulledIn = adoptions.length > 0 ? await this.pulledInNeeds() : [];
    for (const { line, materialItemCode, manufacturerId } of lines) {
      const openQty = openQtyOf(line);
      if (openQty.lte(0)) continue;

      const requested = line.order.requestedDeliveryDate || line.order.orderDate;
      const adopted = adoptedAt.get(line.id);
      const runAt = runAtByPoLine.get(line.id);
      // 발주를 낼 때(채택된 MRP 실행 시점) 이미 확정돼 있던 소요의 납기를 발주 전환 뒤에 앞당겼다면, 앞당긴 필요일에 맞춘 발주로 본다(ADR-007).
      const [earliest] = [requested, needByPoLine.get(line.id), ...pulledIn
        .filter((p) => adopted && runAt && p.materialItemCode === materialItemCode && p.manufacturerId === manufacturerId && p.fixedAt <= runAt && p.movedAt >= adopted)
        .map((p) => p.needDate)].filter((d): d is string => Boolean(d)).sort();

      result.push({
        materialItemCode,
        manufacturerId,
        openQty: openQty.mul(line.stockUnitsPerOrderUnit?.toString() ?? 1),
        expectedDate: earliest,
        rawDeliveryDate: line.order.requestedDeliveryDate || null,
        unreceivedAsOfDate: line.unreceivedAsOfDate || null,
      });
    }

    return result;
  }

  /** 납기를 앞당긴 진행 중 생산 라인의 자재별 현재 필요일 */
  private async pulledInNeeds() {
    const edits = await this.db.customerOrderEditLog.findMany({
      where: { field: "dueDate", customerOrder: { productionOrderId: { not: null } } },
      select: { beforeValue: true, afterValue: true, editedAt: true, customerOrder: { select: { productionOrderId: true } } },
    });
    const moves = edits.filter((e) => e.beforeValue && e.afterValue && e.afterValue < e.beforeValue);
    if (moves.length === 0) return [];
    const orders = await this.db.productionOrder.findMany({
      where: { id: { in: moves.map((m) => m.customerOrder.productionOrderId!) } },
      select: { id: true, manufacturerId: true, lines: {
        where: { status: { in: ["CONFIRMED", "IN_PRODUCTION"] } },
        select: { dueDate: true, snapshots: { where: { status: "ACTIVE" }, select: { fixedAt: true, lines: { select: { materialItemId: true } } } } },
      } },
    });
    return orders.flatMap((o) => {
      const movedAt = moves.filter((m) => m.customerOrder.productionOrderId === o.id).map((m) => m.editedAt).reduce((a, b) => (a > b ? a : b));
      return o.lines.flatMap((l) => l.snapshots.flatMap((s) => s.lines.map((r) => ({
        materialItemCode: r.materialItemId, manufacturerId: o.manufacturerId, fixedAt: s.fixedAt, movedAt,
        needDate: addDays(isoDay(l.dueDate), -NEED_DATE_OFFSET_DAYS),
      }))));
    });
  }

  /** 필요일보다 늦게 오기로 한 미입고 발주. 납기요청일이 없으면 언제 올지 모르므로 함께 알립니다. */
  async listLate(manufacturerId: string, materialItemCodes: Set<string>, needDate: string) {
    const lines = await this.consignedLines({ order: { status: { not: "CANCELLED" } } });
    return lines.flatMap(({ line, materialItemCode, manufacturerId: target }) => {
      const requestedDeliveryDate = line.order.requestedDeliveryDate;
      const openQty = openQtyOf(line);
      if (target !== manufacturerId || !materialItemCodes.has(materialItemCode) || openQty.lte(0)) return [];
      if (requestedDeliveryDate && requestedDeliveryDate <= needDate) return [];
      return [{
        poNumber: line.order.poNumber, vendorName: line.order.vendor.name, materialItemCode, materialItemName: line.itemName,
        openQty: openQty.toString(), unit: line.unit, requestedDeliveryDate,
      }];
    });
  }

  /** 입고 확인 수량. 취소된 발주라도 실제로 받은 수량은 창고에 있으므로 포함합니다. 실제 도착일(arrivedDate)이 있으면 그 날짜로 재고 포함 여부를 판단합니다(DEC-01 결정 전 처리 · Q06). */
  async listReceipts() {
    const lines = await this.consignedLines({ receipts: { some: { status: "CONFIRMED" } } });
    return lines.flatMap(({ line, materialItemCode, manufacturerId }) => line.receipts.map((r) => {
      const qty = dec(String(r.quantity)).mul(line.stockUnitsPerOrderUnit?.toString() ?? 1);
      return {
        materialItemCode,
        manufacturerId,
        qty: r.type === "RETURN" ? qty.neg() : qty,
        receivedOn: r.arrivedDate || r.receiptDate,
      };
    }));
  }
}
