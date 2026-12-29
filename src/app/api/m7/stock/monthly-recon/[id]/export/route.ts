import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  buildMonthlyReconReportWorkbook,
  type LedgerLotRow,
  type MonthlyReconLineResult,
  type MonthlyReconUnitMode,
} from "@/modules/m7/consumption";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const batch = await prisma.monthlyStockReconBatch.findUnique({
      where: { id },
      include: { lines: { orderBy: { itemCode: "asc" } } },
    });
    if (!batch) {
      return NextResponse.json(
        { code: "NOT_FOUND", message: "월말 재고대조 이력을 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const unitMode: MonthlyReconUnitMode = batch.unitMode === "PCS" ? "PCS" : "EA";
    const lines: MonthlyReconLineResult[] = batch.lines.map((l) => ({
      itemCode: l.itemCode,
      itemName: l.itemName,
      spec: l.spec,
      pcsPerPack: l.pcsPerPack,
      erpEaQty: String(l.erpEaQty ?? l.ecountQty),
      ecountQty: String(l.ecountQty),
      warehouseQty: String(l.warehouseQty ?? l.mfrQty),
      packagingQty: String(l.packagingQty ?? 0),
      mfrQty: String(l.mfrQty),
      diffQty: String(l.diffQty),
      status:
        l.status === "MATCH" ||
        l.status === "SURPLUS" ||
        l.status === "SHORTAGE" ||
        l.status === "UNMAPPED"
          ? l.status
          : "UNMAPPED",
      causeEstimate: l.causeEstimate ?? "",
    }));

    const lotRows: LedgerLotRow[] = Array.isArray(batch.lotDetailsJson)
      ? (batch.lotDetailsJson as unknown as LedgerLotRow[])
      : [];

    const xlsxBytes = await buildMonthlyReconReportWorkbook({
      yearMonth: batch.yearMonth,
      manufacturerCode: batch.manufacturerCode,
      warehouseCode: batch.warehouseCode,
      fileName: batch.fileName,
      unitMode,
      sourceColumns: batch.sourceColumns ? batch.sourceColumns.split(/,\s*/).filter(Boolean) : [],
      lines,
      lotRows,
    });

    const downloadName = `재고감리결과보고서_${batch.yearMonth}_${batch.manufacturerCode}.xlsx`;
    return new NextResponse(Buffer.from(xlsxBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return toM7Response(e);
  }
}
