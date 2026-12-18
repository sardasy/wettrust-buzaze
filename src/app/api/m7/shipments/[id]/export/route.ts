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

    const bytes = await exportSalesShipmentExcel(
      batch.lines.map((l, idx) => ({
        shipDate: l.shipDate.toISOString().slice(0, 10),
        seq: String(idx + 1),
        customerName: l.customerName,
        warehouseCode: l.warehouseCode,
        itemCode: l.ecountItemCode!,
        itemName: l.rawItemName,
        qty: Number(l.qty),
        unit: l.unit,
        lotNo: l.lotNo ?? "",
        memo: `${l.orderNo ? `${l.orderNo} / ` : ""}${l.sourceKey}${l.note ? ` · ${l.note}` : ""}`,
      }))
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
