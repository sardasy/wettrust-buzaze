import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  computeSalesPackMetrics,
  exportSalesShipmentExcel,
} from "@/modules/m7/planning-app/infra/ecount-logistics-export";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

async function handleExport(
  req: Request,
  id: string,
  unitPriceOverrides?: Record<string, number | null>
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const batch = await prisma.shipmentReportBatch.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNo: "asc" } } },
    });
    if (!batch) {
      return NextResponse.json(
        { code: "NOT_FOUND", message: "출하보고 배치를 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const unmapped = batch.lines.filter((l) => !l.matched || !l.ecountItemCode);
    if (unmapped.length > 0) {
      return NextResponse.json(
        {
          code: "UNMAPPED_ITEMS",
          message: `ECOUNT 품목코드가 매핑되지 않은 행이 ${unmapped.length}건 있어 판매출고 엑셀을 생성할 수 없습니다: ${unmapped.map((u) => u.rawItemName).join(", ")}`,
          unmapped: unmapped.map((u) => ({
            lineNo: u.lineNo,
            rawItemCode: u.rawItemCode,
            rawItemName: u.rawItemName,
          })),
        },
        { status: 400 }
      );
    }

    const normalizeName = (s: string) =>
      s
        .replace(/㈜|\(주\)|주식회사/g, "")
        .replace(/\s+/g, "")
        .toLowerCase();

    const itemCodes = Array.from(
      new Set(batch.lines.map((l) => l.ecountItemCode!).filter(Boolean))
    );
    const [vendors, items, effectiveBoms] = await Promise.all([
      prisma.vendor.findMany({
        select: {
          ecountVendorCode: true,
          name: true,
          legalName: true,
          aliases: true,
          taxType: true,
        },
      }),
      prisma.item.findMany({
        where: {
          OR: [
            { ecountCode: { in: itemCodes } },
            { ecountItemCode: { in: itemCodes } },
          ],
        },
        select: {
          ecountCode: true,
          ecountItemCode: true,
          spec: true,
          defaultUnitPrice: true,
        },
      }),
      prisma.bomVersion.findMany({
        where: { finishedItemId: { in: itemCodes }, status: "EFFECTIVE" },
        select: { finishedItemId: true, baseQty: true },
      }),
    ]);

    const vendorByNorm = new Map<string, (typeof vendors)[number]>();
    for (const v of vendors) {
      for (const candidate of [v.name, v.legalName ?? "", ...(v.aliases ?? [])]) {
        const key = normalizeName(candidate);
        if (key) vendorByNorm.set(key, v);
      }
    }
    const missingCustomers = [...new Set(batch.lines
      .filter((line) => !vendorByNorm.get(normalizeName(line.customerName))?.ecountVendorCode?.trim())
      .map((line) => line.customerName))];
    if (missingCustomers.length > 0) {
      return NextResponse.json({
        code: "MISSING_ECOUNT_CUSTOMER_CODE",
        message: `ECOUNT 거래처코드를 등록한 후 다시 내보내세요: ${missingCustomers.join(", ")}`,
        customers: missingCustomers,
      }, { status: 400 });
    }
    const itemInfoByCode = new Map<
      string,
      { defaultUnitPrice: number | null; spec: string | null }
    >();
    for (const i of items) {
      const info = {
        defaultUnitPrice:
          i.defaultUnitPrice != null ? Number(i.defaultUnitPrice) : null,
        spec: i.spec ?? null,
      };
      if (i.ecountCode) itemInfoByCode.set(i.ecountCode, info);
      if (i.ecountItemCode) itemInfoByCode.set(i.ecountItemCode, info);
    }
    const bomBaseQtyByCode = new Map(
      effectiveBoms.map((b) => [b.finishedItemId, Number(b.baseQty)])
    );

    const bytes = await exportSalesShipmentExcel(
      batch.lines.map((l, idx) => {
        const code = l.ecountItemCode!;
        const matchedVendor = vendorByNorm.get(normalizeName(l.customerName));
        const customerCode =
          matchedVendor!.ecountVendorCode!.trim();
        const tradeType =
          matchedVendor && matchedVendor.taxType !== "TAXABLE" ? "12" : "11";
        const qty = Number(l.qty);

        const itemInfo = itemInfoByCode.get(code);
        const hasOverride =
          unitPriceOverrides !== undefined &&
          Object.prototype.hasOwnProperty.call(unitPriceOverrides, code);
        const rawUnitPrice = hasOverride
          ? unitPriceOverrides![code]
          : itemInfo?.defaultUnitPrice ?? null;
        const unitPrice =
          rawUnitPrice !== null &&
          rawUnitPrice !== undefined &&
          Number.isFinite(rawUnitPrice) &&
          rawUnitPrice > 0
            ? Math.round(rawUnitPrice)
            : null;
        const supplyAmount =
          unitPrice !== null ? Math.round(qty * unitPrice) : null;
        const vatAmount =
          supplyAmount !== null
            ? tradeType === "12"
              ? 0
              : Math.round(supplyAmount * 0.1)
            : null;
        const totalAmount =
          supplyAmount !== null && vatAmount !== null
            ? supplyAmount + vatAmount
            : null;

        const { ct, pcs } = computeSalesPackMetrics({
          itemCode: code,
          itemName: l.rawItemName,
          spec: itemInfo?.spec,
          qty,
          bomBaseQty: bomBaseQtyByCode.get(code) ?? null,
        });

        const orderRef = `${l.orderNo ? `${l.orderNo} / ` : ""}${l.sourceKey}`;
        const existingNote = (l.note ?? "").trim();
        const combinedNote = existingNote
          ? `${existingNote} | ${orderRef}`
          : orderRef;

        return {
          shipDate: l.shipDate.toISOString().slice(0, 10),
          seq: String(idx + 1),
          customerCode,
          customerName: l.customerName,
          warehouseCode: l.warehouseCode,
          tradeType,
          itemCode: code,
          itemName: l.rawItemName,
          spec: itemInfo?.spec ?? "",
          qty,
          unit: l.unit,
          unitPrice,
          supplyAmount,
          vatAmount,
          totalAmount,
          ct,
          pcs,
          lotNo: l.lotNo ?? "",
          memo2: combinedNote,
        };
      })
    );

    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="ECOUNT_sales_shipment_${batch.manufacturerCode}_${batch.id.slice(0, 8)}.xlsx"`,
      },
    });
  } catch (e) {
    return toM7Response(e);
  }
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return handleExport(req, id);
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  let unitPrices: Record<string, number | null> | undefined;
  try {
    const body = (await req.json()) as {
      unitPrices?: Record<string, number | null>;
    };
    if (body && typeof body.unitPrices === "object" && body.unitPrices !== null) {
      unitPrices = body.unitPrices;
    }
  } catch {
    // Allow empty body POST
  }
  return handleExport(req, id, unitPrices);
}
