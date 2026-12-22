import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  aggregateShipmentsByCustomer,
  aggregateShipmentsByLot,
  RETURNS_EXCLUDED_NOTE,
} from "@/modules/m7/ecount-recon";

/**
 * WP-07: 출하 조회 · 고객별(ECOUNT 거래처코드 기준) 집계 · LOT별 출하량
 * - 원출하 행(ShipmentLine) 기준 집계이므로 엑셀 재다운로드로 수량이 늘어나지 않음 (AC-01)
 * - 고객별 집계는 확정된 customerCode 기준 (R-1, AC-12)
 * - LOT별 출하량에 "반품 미반영(수기 대장 참조)" 명시 (AC-08)
 */
export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);
    const from = url.searchParams.get("from")?.trim() || "";
    const to = url.searchParams.get("to")?.trim() || "";
    const manufacturerCode = url.searchParams.get("manufacturerCode")?.trim() || "";
    const customerCode = url.searchParams.get("customerCode")?.trim() || "";
    const itemCode = url.searchParams.get("itemCode")?.trim() || "";
    const lotNo = url.searchParams.get("lotNo")?.trim() || "";

    const rawLines = await prisma.shipmentLine.findMany({
      where: {
        ...(from || to
          ? {
              shipDate: {
                ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
                ...(to ? { lte: new Date(`${to}T23:59:59.999Z`) } : {}),
              },
            }
          : {}),
        ...(manufacturerCode ? { batch: { manufacturerCode } } : {}),
        ...(customerCode ? { customerCode } : {}),
        ...(itemCode ? { ecountItemCode: itemCode } : {}),
        ...(lotNo ? { lotNo: { contains: lotNo, mode: "insensitive" } } : {}),
      },
      orderBy: [{ shipDate: "desc" }, { id: "desc" }],
      take: 500,
      include: {
        batch: {
          select: { id: true, fileName: true, manufacturerCode: true, batchKind: true },
        },
        lot: {
          select: {
            id: true,
            normalizedLotNo: true,
            decisions: { orderBy: [{ decidedAt: "desc" }, { id: "desc" }], take: 1 },
          },
        },
        exportLines: {
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            exportLogId: true,
            traceKey: true,
            supplyAmount: true,
            vatAmount: true,
            totalAmount: true,
          },
        },
      },
    });

    const lines = rawLines.map((l) => ({
      shipmentLineId: l.id,
      batchId: l.batch.id,
      batchKind: l.batch.batchKind,
      manufacturerCode: l.batch.manufacturerCode,
      shipDate: l.shipDate.toISOString().slice(0, 10),
      customerCode: l.customerCode,
      customerName: l.customerName,
      orderNo: l.orderNo,
      itemCode: l.ecountItemCode ?? l.rawItemCode ?? "",
      itemName: l.rawItemName,
      lotNo: l.lot?.normalizedLotNo ?? l.lotNo,
      shippedQty: Number(l.qty),
      unit: l.unit,
      releaseStatus: l.lot?.decisions[0]?.decision ?? "NOT_RELEASED",
      exportCount: l.exportLines.length,
      latestTraceKey: l.exportLines[0]?.traceKey ?? null,
    }));

    const byCustomer = aggregateShipmentsByCustomer(
      lines.map((l) => ({
        customerCode: l.customerCode,
        customerName: l.customerName,
        shippedQty: l.shippedQty,
      }))
    );

    const byLot = aggregateShipmentsByLot(
      lines.map((l) => ({
        manufacturerCode: l.manufacturerCode,
        itemCode: l.itemCode,
        lotNo: l.lotNo,
        shippedQty: l.shippedQty,
      }))
    );

    const totalShippedQty = lines.reduce((s, l) => s + l.shippedQty, 0);

    return NextResponse.json({
      totalLines: lines.length,
      totalShippedQty,
      returnsExcludedNote: RETURNS_EXCLUDED_NOTE,
      byCustomer,
      byLot,
      lines,
    });
  } catch (e) {
    return toM7Response(e);
  }
}
