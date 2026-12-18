import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { exportWarehouseTransferExcel } from "@/modules/m7/planning-app/infra/ecount-logistics-export";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json().catch(() => ({}))) as { transferIds?: string[] };
    const ids = Array.isArray(body.transferIds) ? body.transferIds.filter(Boolean) : [];
    const transfers = await prisma.warehouseTransfer.findMany({
      where: ids.length > 0 ? { id: { in: ids } } : { status: "PLANNED" },
      orderBy: [{ transferDate: "asc" }, { transferNo: "asc" }],
    });

    if (transfers.length === 0) {
      return NextResponse.json({ code: "NO_TRANSFERS", message: "내보낼 창고이동 내역이 없습니다." }, { status: 400 });
    }

    const bytes = await exportWarehouseTransferExcel(
      transfers.map((t, idx) => ({
        transferDate: t.transferDate.toISOString().slice(0, 10),
        seq: String(idx + 1),
        fromWarehouseCode: t.fromWarehouseCode,
        toWarehouseCode: t.toWarehouseCode,
        itemCode: t.materialItemCode,
        itemName: t.materialItemName ?? t.materialItemCode,
        qty: Number(t.qty),
        unit: t.unit,
        memo: `${t.transferNo}${t.note ? ` · ${t.note}` : ""}`,
      }))
    );

    const now = new Date();
    await prisma.warehouseTransfer.updateMany({
      where: { id: { in: transfers.map((t) => t.id) }, status: "PLANNED" },
      data: { status: "EXPORTED", exportedAt: now },
    });

    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="ECOUNT_warehouse_transfer_${now.toISOString().slice(0, 10).replace(/-/g, "")}.xlsx"`,
      },
    });
  } catch (e) {
    return toM7Response(e);
  }
}
