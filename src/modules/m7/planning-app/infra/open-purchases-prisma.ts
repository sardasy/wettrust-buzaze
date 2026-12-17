import { prisma } from "@/lib/prisma";
import type { OpenPurchasePort } from "../../mrp";
import { dec } from "../../shared/decimal";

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
  async listOpen() {
    const [poLines, manufacturers, items] = await Promise.all([
      prisma.purchaseOrderLine.findMany({
        where: {
          isConsigned: true,
          order: { status: { not: "CANCELLED" } },
        },
        include: {
          order: true,
          // ONLY confirmed warehouse receipts (세종 입고 확인 수량) — NEVER Allocation!
          receipts: {
            where: { status: "CONFIRMED" },
          },
        },
        orderBy: { order: { requestedDeliveryDate: "asc" } },
      }),
      prisma.manufacturer.findMany({ where: { active: true } }),
      prisma.item.findMany({
        select: { id: true, ecountCode: true, ecountItemCode: true },
      }),
    ]);

    const itemCodeById = new Map<string, string>();
    for (const it of items) {
      const code = (it.ecountCode ?? it.ecountItemCode ?? "").trim();
      if (code) itemCodeById.set(it.id, code);
    }

    const result: {
      materialItemCode: string;
      manufacturerId: string;
      openQty: ReturnType<typeof dec>;
      expectedDate: string;
    }[] = [];

    for (const line of poLines) {
      const materialItemCode = line.itemId ? itemCodeById.get(line.itemId) : undefined;
      if (!materialItemCode) continue;

      const locNorm = normName(line.deliveryLocation || line.order.deliveryLocation || "");
      const mfr = manufacturers.find(
        (m) =>
          m.code.toLowerCase() === locNorm ||
          normName(m.name) === locNorm ||
          (locNorm.length >= 2 &&
            (normName(m.name).includes(locNorm) || locNorm.includes(normName(m.name))))
      );
      if (!mfr) continue;

      // Subtract ONLY confirmed receipts (RECEIPT - RETURN), NEVER Allocation!
      let receivedNet = dec(0);
      for (const r of line.receipts) {
        const q = dec(String(r.quantity));
        receivedNet = r.type === "RETURN" ? receivedNet.minus(q) : receivedNet.plus(q);
      }

      const openQty = dec(String(line.orderQty)).minus(receivedNet);
      if (openQty.lte(0)) continue;

      result.push({
        materialItemCode,
        manufacturerId: mfr.id,
        openQty,
        expectedDate: line.order.requestedDeliveryDate || line.order.orderDate,
      });
    }

    return result;
  }
}
