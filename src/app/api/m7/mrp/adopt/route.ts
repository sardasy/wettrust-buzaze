import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { isValidIsoDate } from "@/lib/date-validation";
import { prisma } from "@/lib/prisma";
import { normUnit, sameUnit } from "@/modules/m7/item-master";
import { PlanningError } from "@/modules/m7/planning-app";
import { getM7, requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { preferredM7Vendors } from "@/modules/m7/planning-app/infra/vendors";
import { dec, Decimal } from "@/modules/m7/shared/decimal";
import { kstDate } from "@/modules/m7/shared/time";

interface AdoptBody {
  mrpRunLineIds?: string[];
  orderDate?: string;
  vendorByMaterial?: Record<string, string>;
  /** 발주 단위당 단가. 품목 기본 단가가 없으면 필수이고, 0은 무상 발주를 뜻합니다. */
  unitPriceByMaterial?: Record<string, number>;
  /** 납기요청일. 비우면 MRP 필요일을 쓰고, 필요일이 발주일보다 앞이면 필수입니다. */
  deliveryDate?: string;
}

const key = (material: string, manufacturer: string) => JSON.stringify([material, manufacturer]);
const dateText = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;
const normalizeUnit = (unit: string) => normUnit(unit) ?? unit.trim().toUpperCase();

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  try {
    const body = (await req.json()) as AdoptBody;
    const ids = [...new Set((Array.isArray(body.mrpRunLineIds) ? body.mrpRunLineIds : [])
      .filter((id) => typeof id === "string" && id.trim()))];
    if (!ids.length) throw new PlanningError("INVALID_INPUT", "발주로 전환할 MRP 권고 행을 선택하세요.");
    const orderDate = body.orderDate?.trim() || kstDate(new Date());
    const parsedDate = new Date(`${orderDate}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate) || !Number.isFinite(parsedDate.getTime()) || dateText(parsedDate) !== orderDate) {
      throw new PlanningError("INVALID_INPUT", "발주일은 유효한 YYYY-MM-DD 형식이어야 합니다.");
    }
    const deliveryDate = body.deliveryDate?.trim() || null;
    if (deliveryDate && (!isValidIsoDate(deliveryDate) || deliveryDate < orderDate)) {
      throw new PlanningError("INVALID_INPUT", `납기요청일은 발주일(${orderDate})과 같거나 뒤인 날짜여야 합니다.`);
    }

    const result = await prisma.$transaction(async (tx) => {
      const latest = await tx.mrpRun.findFirst({
        orderBy: [{ runAt: "desc" }, { id: "desc" }], select: { id: true },
      });
      const requested = await tx.mrpRunLine.findMany({
        where: { id: { in: ids } },
        orderBy: [{ manufacturerId: "asc" }, { materialItemId: "asc" }],
      });
      if (!latest || requested.length !== ids.length || requested.some((line) => line.runId !== latest.id)) {
        throw new PlanningError("STALE_MRP", "최신 MRP 결과에서 권고 행을 다시 선택하세요.");
      }
      const adopted = await tx.suggestionAdoption.findMany({
        where: { mrpRunLineId: { in: ids } }, select: { mrpRunLineId: true },
      });
      const adoptedIds = new Set(adopted.map((line) => line.mrpRunLineId));
      const targets = requested.filter((line) => !adoptedIds.has(line.id) && line.suggestedQty.gt(0));
      if (!targets.length) throw new PlanningError("ALREADY_ADOPTED", "전환할 권고 행이 없습니다.");


      const current = await getM7({ tx }).planning.calculateMrp();
      const currentByPair = new Map(current.lines.map((line) => [key(line.materialItemCode, line.manufacturerId), line]));
      for (const target of targets) {
        const line = currentByPair.get(key(target.materialItemId, target.manufacturerId));
        if (!line || !line.suggestedQty.gt(0) ||
            !line.suggestedQty.eq(target.suggestedQty.toString()) ||
            line.needDate !== dateText(target.needDate) || line.orderByDate !== dateText(target.orderByDate)) {
          throw new PlanningError("STALE_MRP", "현재 재고, 미입고 발주 또는 소요량이 바뀌었습니다. MRP를 다시 실행하세요.");
        }
        if (line.attributionPending) {
          throw new PlanningError(
            "ATTRIBUTION_REQUIRED",
            `${target.materialItemId}: 재고 기준일 이전에 납기가 도래한 미확인 발주(${line.unattributedOpenPurchase?.toString() ?? "0"})가 실재고에 이미 포함되었는지 귀속이 확인되지 않았습니다. 입고 확인(실제 도착일) 또는 미입고 기준일을 먼저 확정하세요.`
          );
        }
      }

      const materialCodes = [...new Set(targets.map((line) => line.materialItemId))];
      const manufacturerIds = [...new Set(targets.map((line) => line.manufacturerId))];
      const [items, manufacturers, requirements, vendors] = await Promise.all([
        tx.item.findMany({ where: { ecountCode: { in: materialCodes }, isActive: true }, include: { conversions: true } }),
        tx.manufacturer.findMany({ where: { id: { in: manufacturerIds }, active: true } }),
        tx.requirementLine.findMany({
          where: {
            materialItemId: { in: materialCodes }, procurementType: "WT_CONSIGNED", tracked: true,
            snapshot: { status: "ACTIVE", poLine: {
              status: { in: ["CONFIRMED", "IN_PRODUCTION"] }, order: { manufacturerId: { in: manufacturerIds } },
            } },
          },
          select: { materialItemId: true, stockUnit: true, snapshot: { select: {
            poLine: { select: { order: { select: { manufacturerId: true } } } },
          } } },
        }),
        tx.vendor.findMany({ where: { isActive: true }, select: { id: true, name: true, taxType: true } }),
      ]);
      const vendorById = new Map(vendors.map((vendor) => [vendor.id, vendor]));
      const preferred = await preferredM7Vendors(tx, items, new Set(vendorById.keys()));
      const itemByCode = new Map(items.map((item) => [item.ecountCode, item]));
      const manufacturerById = new Map(manufacturers.map((manufacturer) => [manufacturer.id, manufacturer]));
      const unitsByPair = new Map<string, Set<string>>();
      for (const requirement of requirements) {
        const pair = key(requirement.materialItemId, requirement.snapshot.poLine.order.manufacturerId);
        const units = unitsByPair.get(pair) ?? new Set<string>();
        units.add(normalizeUnit(requirement.stockUnit));
        unitsByPair.set(pair, units);
      }

      const prepared = targets.map((target) => {
        const item = itemByCode.get(target.materialItemId);
        const manufacturer = manufacturerById.get(target.manufacturerId);
        if (!item || !manufacturer) throw new PlanningError("INVALID_MASTER", "활성 품목 또는 제조소를 찾을 수 없습니다.");
        const vendorId = body.vendorByMaterial?.[target.materialItemId]?.trim() || preferred.get(item.id);
        if (!vendorId) throw new PlanningError("VENDOR_REQUIRED", `${target.materialItemId}의 발주 업체를 선택하세요.`);
        const unit = normalizeUnit(item.unit);
        const [stockUnit, ...otherUnits] = unitsByPair.get(key(target.materialItemId, target.manufacturerId)) ?? [];
        if (!stockUnit || otherUnits.some((other) => !sameUnit(stockUnit, other))) {
          throw new PlanningError("INVALID_STOCK_UNIT", `${target.materialItemId}의 확정 소요량에 재고 단위를 하나로 지정해야 합니다.`);
        }
        const conversion = item.conversions.find((value) => normalizeUnit(value.bomUnit) === unit);
        const factor = sameUnit(unit, stockUnit) ? dec(1)
          : item.stockUnit && sameUnit(normalizeUnit(item.stockUnit), stockUnit) && conversion?.verifiedBy && conversion.verifiedAt
            ? dec(conversion.factor.toString()) : null;
        if (!factor?.gt(0)) {
          throw new PlanningError("UNVERIFIED_CONVERSION", `${target.materialItemId}: 구매 단위 ${item.unit} → 재고 단위 ${stockUnit} 환산을 확인하세요.`);
        }
        const qty = dec(target.suggestedQty.toString()).div(factor).toDecimalPlaces(3, Decimal.ROUND_UP);
        const entered = body.unitPriceByMaterial?.[target.materialItemId];
        const unitPrice = typeof entered === "number" && Number.isFinite(entered) && entered >= 0
          ? entered : item.defaultUnitPrice === null ? null : Number(item.defaultUnitPrice);
        return { target, item, manufacturer, vendorId, factor, qty, unitPrice };
      });

      // 단가를 모르는 자재가 무상으로 발주되거나, 이미 지난 날짜로 납기를 요청하지 않도록 막습니다.
      const unpriced = [...new Set(prepared.filter((line) => line.unitPrice === null).map((line) => `${line.item.name}(${line.item.ecountCode})`))];
      if (unpriced.length) {
        throw new PlanningError("PRICE_REQUIRED", `단가가 없는 자재입니다: ${unpriced.join(", ")}. 단가를 입력하세요. 무상이면 0을 입력합니다.`);
      }
      const overdue = prepared.filter((line) => { const need = dateText(line.target.needDate); return need !== null && need < orderDate; });
      if (!deliveryDate && overdue.length) {
        throw new PlanningError("DELIVERY_DATE_REQUIRED", `필요일이 이미 지난 자재가 ${overdue.length}건 있습니다. 업체와 협의한 납기요청일을 입력하세요.`);
      }

      const groups = new Map<string, typeof prepared>();
      for (const line of prepared) {
        if (!vendorById.has(line.vendorId)) throw new PlanningError("UNKNOWN_VENDOR", "활성 발주 업체를 선택하세요.");
        const groupKey = key(line.vendorId, line.manufacturer.id);
        const group = groups.get(groupKey) ?? [];
        group.push(line);
        groups.set(groupKey, group);
      }

      const prefix = `MRP-${orderDate.replaceAll("-", "")}-`;
      const existing = await tx.purchaseOrder.findMany({ where: { poNumber: { startsWith: prefix } }, select: { poNumber: true } });
      let seq = existing.reduce((max, order) => Math.max(max, Number(order.poNumber.slice(prefix.length)) || 0), 0);
      const orders = [];
      for (const lines of groups.values()) {
        const { manufacturer, vendorId } = lines[0];
        const vendor = vendorById.get(vendorId)!;
        const poNumber = `${prefix}${String(++seq).padStart(3, "0")}`;
        const needDates = lines.map(({ target }) => dateText(target.needDate)).filter((date): date is string => date !== null).sort();
        const order = await tx.purchaseOrder.create({
          data: {
            poNumber, vendorId, orderDate, requestedDeliveryDate: deliveryDate ?? needDates[0] ?? null,
            deliveryLocation: manufacturer.name, status: "CONFIRMED",
            note: `M7 MRP 권고 전환 (run ${latest.id.slice(0, 8)}, by ${user})`,
          },
        });
        for (const [index, { target, item, factor, qty, unitPrice: price }] of lines.entries()) {
          const unitPrice = price!;
          const purchaseLine = await tx.purchaseOrderLine.create({
            data: {
              orderId: order.id, lineCode: `${poNumber}-L${String(index + 1).padStart(2, "0")}`,
              itemId: item.id, itemName: item.name, spec: item.spec, unit: item.unit,
              orderQty: qty.toString(), unitPrice, taxType: vendor.taxType,
              paymentType: unitPrice === 0 ? "FREE" : "PAID",
              manufacturerId: manufacturer.id, stockUnitsPerOrderUnit: factor.toString(),
              deliveryLocation: manufacturer.name, isConsigned: true,
              note: `MRP 필요일 ${dateText(target.needDate) ?? "-"} / 발주마감 ${dateText(target.orderByDate) ?? "-"}`,
            },
          });
          await tx.suggestionAdoption.create({
            data: { mrpRunLineId: target.id, purchaseOrderLineId: purchaseLine.id, adoptedBy: user },
          });
        }
        orders.push({ id: order.id, poNumber, vendorName: vendor.name, lineCount: lines.length });
      }
      const selections = new Map(prepared.map((line) => [line.item.id, line]));
      for (const { item, vendorId: selection } of selections.values()) {
        if (item.vendorId === selection) continue;
        await tx.item.update({ where: { id: item.id }, data: { vendorId: selection } });
        await tx.approvalRecord.create({
          data: {
            id: randomUUID(), subjectType: "ITEM_VENDOR", subjectId: item.id,
            requestedBy: user, decidedBy: user, decision: "VENDOR_SELECTED",
            comment: JSON.stringify({ previousVendorId: item.vendorId, vendorId: selection, mrpRunId: latest.id }),
          },
        });
      }
      return { orders, adoptedCount: targets.length, skippedAlreadyAdopted: adopted.length, orderDate };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
    return Response.json(result);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
      return Response.json({
        code: "ADOPTION_CONFLICT", message: "다른 발주 전환과 충돌했습니다. 최신 MRP 결과를 다시 확인하세요.",
      }, { status: 409 });
    }
    return toM7Response(error);
  }
}
