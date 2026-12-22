import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { isQualityIncidentType } from "@/modules/m7/quality-incident";

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);
    const status = url.searchParams.get("status")?.trim();
    const lotId = url.searchParams.get("lotId")?.trim() || "";
    const incidentType = url.searchParams.get("incidentType")?.trim().toUpperCase() || "";

    const incidents = await prisma.unreleasedShipmentIncident.findMany({
      where: {
        ...(status === "OPEN" ||
        status === "RESOLVED_PASS" ||
        status === "ESCALATED_RECALL" ||
        status === "RESOLVED_EXCEPTION"
          ? { status }
          : {}),
        ...(lotId ? { lotId } : {}),
        ...(incidentType && isQualityIncidentType(incidentType)
          ? { incidentType }
          : {}),
      },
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
        incidentType: i.incidentType,
        shipmentLineId: i.shipmentLineId,
        batchId: i.shipmentLine?.batchId ?? null,
        lineNo: i.shipmentLine?.lineNo ?? null,
        orderNo: i.shipmentLine?.orderNo ?? null,
        lotId: i.lotId,
        lotNoRaw: i.lotNoRaw,
        normalizedLotNo: i.lot?.normalizedLotNo ?? null,
        manufacturerCode: i.manufacturerCode,
        itemCode: i.itemCode,
        customerName: i.customerName,
        qty: i.qty !== null ? Number(i.qty) : null,
        shipDate: i.shipDate ? i.shipDate.toISOString().slice(0, 10) : null,
        releasedAt: i.releasedAt?.toISOString() ?? null,
        sameDayRelease: i.sameDayRelease,
        description: i.description,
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

/**
 * WP-09: 통합 품질사건 등록 (WP-08A 무판정 출하 사건과 단일 테이블·단일 LOT 이력으로 통합)
 */
export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json()) as {
      lotId?: string;
      incidentType?: string;
      description?: string;
      customerName?: string | null;
      qty?: number | null;
    };

    const lotId = (body.lotId ?? "").trim();
    const incidentType = (body.incidentType ?? "QUALITY_DEFECT").trim().toUpperCase();
    const description = (body.description ?? "").trim();

    if (!lotId || !description) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "LOT와 사건 내용을 입력하세요." },
        { status: 400 }
      );
    }
    if (!isQualityIncidentType(incidentType)) {
      return NextResponse.json(
        { code: "INVALID_INCIDENT_TYPE", message: `지원하지 않는 품질사건 유형입니다: ${incidentType}` },
        { status: 400 }
      );
    }

    const lot = await prisma.lot.findUnique({ where: { id: lotId } });
    if (!lot) {
      return NextResponse.json(
        { code: "LOT_NOT_FOUND", message: "LOT를 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const suffix = createHash("sha256")
      .update(`QI:${lot.id}:${incidentType}:${Date.now()}:${Math.random()}`)
      .digest("hex")
      .slice(0, 6)
      .toUpperCase();
    const incidentCode = `QI-${dateTag}-${suffix}`;

    const created = await prisma.unreleasedShipmentIncident.create({
      data: {
        incidentCode,
        incidentType,
        lotId: lot.id,
        lotNoRaw: lot.normalizedLotNo,
        manufacturerCode: lot.manufacturerCode,
        itemCode: lot.itemCode,
        customerName: body.customerName?.trim() || null,
        qty:
          body.qty !== undefined && body.qty !== null && Number.isFinite(Number(body.qty))
            ? String(body.qty)
            : null,
        description,
        status: "OPEN",
      },
    });

    return NextResponse.json(
      {
        incident: {
          ...created,
          qty: created.qty !== null ? Number(created.qty) : null,
          shipDate: created.shipDate ? created.shipDate.toISOString().slice(0, 10) : null,
          releasedAt: created.releasedAt?.toISOString() ?? null,
          resolvedAt: created.resolvedAt?.toISOString() ?? null,
          createdAt: created.createdAt.toISOString(),
        },
        recordedBy: user,
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
