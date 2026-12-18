import type { PaymentType, TaxType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

interface AdoptBody {
  mrpRunLineIds?: string[];
  orderDate?: string;
  /** 자재 품번 → 발주 업체 ID. 품목 마스터에 업체가 없을 때 지정합니다. */
  vendorByMaterial?: Record<string, string>;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

function kstToday(): string {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

// POST /api/m7/mrp/adopt -> MRP 발주 권고 행을 구매관리 > 부자재 발주(WT 사급)로 전환
// 업체별로 발주서 1건씩 만들고, 권고 행↔발주 행을 SuggestionAdoption으로 남깁니다(같은 권고 행은 한 번만).
export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  try {
    const body = (await req.json()) as AdoptBody;
    const ids = [...new Set((Array.isArray(body.mrpRunLineIds) ? body.mrpRunLineIds : []).filter(Boolean))];
    const orderDate = (body.orderDate || "").trim() || kstToday();
    const vendorByMaterial = body.vendorByMaterial ?? {};
    if (ids.length === 0) {
      return Response.json({ code: "INVALID_INPUT", message: "발주로 전환할 MRP 권고 행을 선택하세요." }, { status: 400 });
    }
    if (!YMD.test(orderDate)) {
      return Response.json({ code: "INVALID_INPUT", message: "발주일은 YYYY-MM-DD 형식이어야 합니다." }, { status: 400 });
    }

    const [runLines, adopted] = await Promise.all([
      prisma.mrpRunLine.findMany({ where: { id: { in: ids } } }),
      prisma.suggestionAdoption.findMany({ where: { mrpRunLineId: { in: ids } }, select: { mrpRunLineId: true } }),
    ]);
    const adoptedSet = new Set(adopted.map((a) => a.mrpRunLineId));
    const targets = runLines.filter((l) => !adoptedSet.has(l.id) && Number(l.suggestedQty) > 0);
    if (targets.length === 0) {
      return Response.json(
        { code: "NOTHING_TO_ADOPT", message: "전환할 권고 행이 없습니다(이미 발주로 전환됐거나 권고 수량이 0입니다)." },
        { status: 409 }
      );
    }

    const materialCodes = [...new Set(targets.map((t) => t.materialItemId))];
    const [items, manufacturers] = await Promise.all([
      prisma.item.findMany({
        where: { ecountCode: { in: materialCodes } },
        select: {
          id: true, ecountCode: true, name: true, spec: true, unit: true, defaultUnitPrice: true, vendorId: true,
        },
      }),
      prisma.manufacturer.findMany({ select: { id: true, name: true } }),
    ]);
    const itemByCode = new Map(items.map((i) => [i.ecountCode!, i]));
    const mfrName = new Map(manufacturers.map((m) => [m.id, m.name]));

    const missingItem = materialCodes.filter((c) => !itemByCode.has(c));
    if (missingItem.length > 0) {
      return Response.json(
        { code: "UNKNOWN_MATERIAL", message: `품목 마스터에 없는 자재가 있습니다: ${missingItem.join(", ")}`, details: missingItem },
        { status: 400 }
      );
    }
    const vendorOf = (code: string) => (vendorByMaterial[code] || "").trim() || itemByCode.get(code)!.vendorId || null;
    const missingVendor = materialCodes.filter((c) => !vendorOf(c));
    if (missingVendor.length > 0) {
      return Response.json(
        {
          code: "VENDOR_REQUIRED",
          message: `발주 업체가 지정되지 않은 자재가 있습니다: ${missingVendor.join(", ")}. 업체를 선택해 주세요.`,
          details: missingVendor,
        },
        { status: 400 }
      );
    }

    const vendorIds = [...new Set(materialCodes.map((c) => vendorOf(c)!))];
    const vendors = await prisma.vendor.findMany({ where: { id: { in: vendorIds } }, select: { id: true, name: true, taxType: true } });
    const vendorById = new Map(vendors.map((v) => [v.id, v]));
    const unknownVendor = vendorIds.filter((v) => !vendorById.has(v));
    if (unknownVendor.length > 0) {
      return Response.json({ code: "UNKNOWN_VENDOR", message: "존재하지 않는 업체가 지정되었습니다." }, { status: 400 });
    }

    const groups = new Map<string, typeof targets>();
    for (const t of targets) {
      const v = vendorOf(t.materialItemId)!;
      groups.set(v, [...(groups.get(v) ?? []), t]);
    }

    const ymd = orderDate.replace(/-/g, "");
    const created = await prisma.$transaction(async (tx) => {
      // 동시에 같은 권고 행을 전환하는 요청을 한 번 더 걸러냅니다.
      const raced = await tx.suggestionAdoption.count({ where: { mrpRunLineId: { in: targets.map((t) => t.id) } } });
      if (raced > 0) {
        throw Object.assign(new Error("다른 사용자가 방금 같은 권고 행을 발주로 전환했습니다. 새로고침 후 다시 시도하세요."), {
          code: "ALREADY_ADOPTED",
        });
      }
      const existingCount = await tx.purchaseOrder.count({ where: { poNumber: { startsWith: `MRP-${ymd}-` } } });
      let seq = existingCount;
      const out: { id: string; poNumber: string; vendorName: string; lineCount: number }[] = [];

      for (const [vendorId, lines] of groups) {
        const vendor = vendorById.get(vendorId)!;
        let poNumber = "";
        do {
          seq += 1;
          poNumber = `MRP-${ymd}-${String(seq).padStart(3, "0")}`;
        } while (await tx.purchaseOrder.findUnique({ where: { poNumber }, select: { id: true } }));

        const needDates = lines.map((l) => l.needDate?.toISOString().slice(0, 10)).filter((d): d is string => Boolean(d)).sort();
        const sorted = [...lines].sort((a, b) => a.materialItemId.localeCompare(b.materialItemId));
        const firstLocation = mfrName.get(sorted[0].manufacturerId) ?? "";

        const order = await tx.purchaseOrder.create({
          data: {
            poNumber,
            vendorId,
            orderDate,
            requestedDeliveryDate: needDates[0] ?? null,
            deliveryLocation: firstLocation || null,
            status: "CONFIRMED",
            note: `M7 MRP 권고 전환 (run ${sorted[0].runId.slice(0, 8)}, by ${user})`,
            lines: {
              create: sorted.map((l, idx) => {
                const item = itemByCode.get(l.materialItemId)!;
                const unitPrice = item.defaultUnitPrice ? Number(item.defaultUnitPrice) : 0;
                const location = mfrName.get(l.manufacturerId) ?? firstLocation;
                return {
                  lineCode: `${poNumber}-L${String(idx + 1).padStart(2, "0")}`,
                  itemId: item.id,
                  itemName: item.name,
                  spec: item.spec,
                  unit: item.unit || "ea",
                  orderQty: l.suggestedQty,
                  unitPrice,
                  taxType: vendor.taxType as TaxType,
                  paymentType: (unitPrice === 0 ? "FREE" : "PAID") as PaymentType,
                  deliveryLocation: location,
                  isConsigned: true,
                  note: `MRP 필요일 ${l.needDate?.toISOString().slice(0, 10) ?? "-"} / 발주마감 ${l.orderByDate?.toISOString().slice(0, 10) ?? "-"}`,
                };
              }),
            },
          },
          include: { lines: { orderBy: { lineCode: "asc" } } },
        });

        const lineIdByCode = new Map(order.lines.map((ol) => [ol.lineCode, ol.id]));
        await tx.suggestionAdoption.createMany({
          data: sorted.map((l, idx) => ({
            mrpRunLineId: l.id,
            purchaseOrderLineId: lineIdByCode.get(`${poNumber}-L${String(idx + 1).padStart(2, "0")}`)!,
            adoptedBy: user,
          })),
        });

        out.push({ id: order.id, poNumber, vendorName: vendor.name, lineCount: order.lines.length });
      }
      return out;
    });

    return Response.json({
      orders: created,
      adoptedCount: targets.length,
      skippedAlreadyAdopted: runLines.filter((l) => adoptedSet.has(l.id)).length,
      orderDate,
    });
  } catch (e) {
    return toM7Response(e);
  }
}
