import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);
    const status = url.searchParams.get("status")?.trim();
    const incidents = await prisma.unreleasedShipmentIncident.findMany({
      where:
        status === "OPEN" ||
        status === "RESOLVED_PASS" ||
        status === "ESCALATED_RECALL" ||
        status === "RESOLVED_EXCEPTION"
          ? { status }
          : undefined,
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      take: 100,
      include: {
        lot: {
          include: {
            decisions: { orderBy: [{ decidedAt: "desc" }, { id: "desc" }], take: 1 },
          },
        },
        shipmentLine: {
          select: { batchId: true, lineNo: true, orderNo: true },
        },
      },
    });

    return NextResponse.json({
      incidents: incidents.map((i) => ({
        id: i.id,
        incidentCode: i.incidentCode,
        shipmentLineId: i.shipmentLineId,
        batchId: i.shipmentLine.batchId,
        lineNo: i.shipmentLine.lineNo,
        orderNo: i.shipmentLine.orderNo,
        lotId: i.lotId,
        lotNoRaw: i.lotNoRaw,
        normalizedLotNo: i.lot?.normalizedLotNo ?? null,
        manufacturerCode: i.manufacturerCode,
        itemCode: i.itemCode,
        customerName: i.customerName,
        qty: Number(i.qty),
        shipDate: i.shipDate.toISOString().slice(0, 10),
        releasedAt: i.releasedAt?.toISOString() ?? null,
        sameDayRelease: i.sameDayRelease,
        latestDecision: i.lot?.decisions[0]?.decision ?? null,
        status: i.status,
        resolutionNote: i.resolutionNote,
        resolvedBy: i.resolvedBy,
        resolvedAt: i.resolvedAt?.toISOString() ?? null,
        createdAt: i.createdAt.toISOString(),
      })),
    });
  } catch (e) {
    return toM7Response(e);
  }
}
