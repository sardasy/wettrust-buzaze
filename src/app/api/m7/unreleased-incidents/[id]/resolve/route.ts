import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const body = (await req.json()) as {
      action?: "RESOLVED_PASS" | "ESCALATED_RECALL" | "RESOLVED_EXCEPTION";
      resolutionNote?: string;
    };

    const action = body.action ?? "RESOLVED_PASS";
    const resolutionNote = (body.resolutionNote ?? "").trim();
    if (!resolutionNote) {
      return NextResponse.json(
        { code: "REASON_REQUIRED", message: "사건 처리 사유를 입력해야 합니다." },
        { status: 400 }
      );
    }

    const incident = await prisma.unreleasedShipmentIncident.findUnique({
      where: { id },
      include: {
        lot: {
          include: {
            decisions: { orderBy: [{ decidedAt: "desc" }, { id: "desc" }], take: 1 },
          },
        },
      },
    });
    if (!incident) {
      return NextResponse.json(
        { code: "NOT_FOUND", message: "무판정 출하 사건을 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    if (action === "RESOLVED_PASS") {
      const latest = incident.lot?.decisions[0];
      if (!latest || latest.decision !== "PASS") {
        return NextResponse.json(
          {
            code: "LOT_NOT_PASS",
            message:
              "사후 PASS 판정이 완료된 LOT만 RESOLVED_PASS로 해소할 수 있습니다. 먼저 해당 LOT에 증빙 첨부 및 PASS 판정을 등록하세요.",
          },
          { status: 400 }
        );
      }
    }

    const updated = await prisma.unreleasedShipmentIncident.update({
      where: { id },
      data: {
        status: action,
        resolutionNote,
        resolvedBy: user,
        resolvedAt: new Date(),
        ...(action === "RESOLVED_PASS" && incident.lot?.decisions[0]
          ? { releasedAt: incident.lot.decisions[0].decidedAt }
          : {}),
      },
    });

    return NextResponse.json({
      incident: {
        ...updated,
        qty: updated.qty !== null ? Number(updated.qty) : null,
        shipDate: updated.shipDate ? updated.shipDate.toISOString().slice(0, 10) : null,
        releasedAt: updated.releasedAt?.toISOString() ?? null,
        resolvedAt: updated.resolvedAt?.toISOString() ?? null,
        createdAt: updated.createdAt.toISOString(),
      },
    });
  } catch (e) {
    return toM7Response(e);
  }
}
