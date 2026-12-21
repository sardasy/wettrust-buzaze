import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { exportSalesShipmentExcel } from "@/modules/m7/planning-app/infra/ecount-logistics-export";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const batch = await prisma.shipmentReportBatch.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNo: "asc" } } },
    });
    if (!batch) {
      return NextResponse.json({ code: "NOT_FOUND", message: "출하보고 배치를 찾을 수 없습니다." }, { status: 404 });
    }

    const unmapped = batch.lines.filter((l) => !l.matched || !l.ecountItemCode);
    if (unmapped.length > 0) {
      return NextResponse.json(
        {
          code: "UNMAPPED_ITEMS",
          message: `ECOUNT 품목코드가 매핑되지 않은 행이 ${unmapped.length}건 있어 판매출고 엑셀을 생성할 수 없습니다: ${unmapped.map((u) => u.rawItemName).join(", ")}`,
          unmapped: unmapped.map((u) => ({ lineNo: u.lineNo, rawItemCode: u.rawItemCode, rawItemName: u.rawItemName })),
        },
        { status: 400 }
      );
    }

    const normalizeName = (s: string) =>
      s
        .replace(/㈜|\(주\)|주식회사/g, "")
        .replace(/\s+/g, "")
        .toLowerCase();

    const itemCodes = Array.from(new Set(batch.lines.map((l) => l.ecountItemCode!).filter(Boolean)));
    const [vendors, items] = await Promise.all([
      prisma.vendor.findMany({
        select: {
          ecountVendorCode: true,
          businessRegNoDigits: true,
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
        select: { ecountCode: true, ecountItemCode: true, defaultUnitPrice: true },
      }),
    ]);

    const vendorByNorm = new Map<string, (typeof vendors)[number]>();
    for (const v of vendors) {
      for (const candidate of [v.name, v.legalName ?? "", ...(v.aliases ?? [])]) {
        const key = normalizeName(candidate);
        if (key) vendorByNorm.set(key, v);
      }
    }
    const priceByCode = new Map<string, number>();
    for (const i of items) {
      const price = i.defaultUnitPrice ? Number(i.defaultUnitPrice) : 0;
      if (i.ecountCode) priceByCode.set(i.ecountCode, price);
      if (i.ecountItemCode) priceByCode.set(i.ecountItemCode, price);
    }

    const bytes = await exportSalesShipmentExcel(
      batch.lines.map((l, idx) => {
        const matchedVendor = vendorByNorm.get(normalizeName(l.customerName));
        const customerCode =
          matchedVendor?.ecountVendorCode ?? matchedVendor?.businessRegNoDigits ?? "";
        const tradeType =
          matchedVendor && matchedVendor.taxType !== "TAXABLE" ? "12" : "11";
        const qty = Number(l.qty);
        const unitPrice = Math.round(priceByCode.get(l.ecountItemCode!) ?? 0);
        const supplyAmount = Math.round(qty * unitPrice);
        const vatAmount = tradeType === "12" ? 0 : Math.round(supplyAmount * 0.1);

        return {
          shipDate: l.shipDate.toISOString().slice(0, 10),
          seq: String(idx + 1),
          customerCode,
          customerName: l.customerName,
          warehouseCode: l.warehouseCode,
          tradeType,
          itemCode: l.ecountItemCode!,
          itemName: l.rawItemName,
          qty,
          unit: l.unit,
          unitPrice,
          supplyAmount,
          vatAmount,
          lotNo: l.lotNo ?? "",
          memo: `${l.orderNo ? `${l.orderNo} / ` : ""}${l.sourceKey}`,
          memo2: l.note ?? "",
        };
      })
    );

    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="ECOUNT_sales_shipment_${batch.manufacturerCode}_${batch.id.slice(0, 8)}.xlsx"`,
      },
    });
  } catch (e) {
    return toM7Response(e);
  }
}
