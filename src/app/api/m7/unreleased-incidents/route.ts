import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  isInvestigationStatus,
  isQualityIncidentType,
} from "@/modules/m7/quality-incident";
import { kstDate } from "@/modules/m7/shared/time";

function parseIsoDateStrict(value: string): Date | null {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);
    const status = url.searchParams.get("status")?.trim();
    const investigationStatus = url.searchParams.get("investigationStatus")?.trim().toUpperCase() || "";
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
        ...(investigationStatus && isInvestigationStatus(investigationStatus)
          ? { investigationStatus }
          : {}),
        ...(lotId ? { lotId } : {}),
        ...(incidentType && isQualityIncidentType(incidentType)
          ? { incidentType }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }],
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
        events: {
          orderBy: [{ recordedAt: "asc" }, { id: "asc" }],
        },
        actualRecallCases: {
          orderBy: { initiatedAt: "desc" },
          select: {
            id: true,
            recallNo: true,
            status: true,
            fullyRecovered: true,
            initiatedOn: true,
          },
        },
        mfdsReviews: {
          orderBy: { reviewedAt: "desc" },
          take: 1,
        },
        mfdsSnapshots: {
          orderBy: { versionNo: "desc" },
          select: {
            id: true,
            versionNo: true,
            reportKind: true,
            createdAt: true,
            submissions: { select: { id: true, receiptNo: true, submittedOn: true } },
          },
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
        // WP-08A 출하 게이트 해소 상태 (보존)
        status: i.status,
        resolutionNote: i.resolutionNote,
        resolvedBy: i.resolvedBy,
        resolvedAt: i.resolvedAt?.toISOString() ?? null,
        // WP-09 2차 품질사건 조사·조치·종결 상태
        occurredOn: i.occurredOn ? i.occurredOn.toISOString().slice(0, 10) : null,
        receivedBy: i.receivedBy,
        sourceDocRef: i.sourceDocRef,
        investigationStatus: i.investigationStatus,
        impactScopeSummary: i.impactScopeSummary,
        investigationSummary: i.investigationSummary,
        actionSummary: i.actionSummary,
        unresolvedDisposition: i.unresolvedDisposition,
        closedBy: i.closedBy,
        closedAt: i.closedAt?.toISOString() ?? null,
        closureReason: i.closureReason,
        createdAt: i.createdAt.toISOString(),
        events: i.events.map((e) => ({
          id: e.id,
          eventType: e.eventType,
          fromStatus: e.fromStatus,
          toStatus: e.toStatus,
          title: e.title,
          content: e.content,
          assignee: e.assignee,
          dueDate: e.dueDate,
          evidenceRef: e.evidenceRef,
          recordedBy: e.recordedBy,
          recordedAt: e.recordedAt.toISOString(),
        })),
        actualRecallCases: i.actualRecallCases,
        latestMfdsReview: i.mfdsReviews[0]
          ? {
              determination: i.mfdsReviews[0].determination,
              dueDate: i.mfdsReviews[0].dueDate,
              reviewedBy: i.mfdsReviews[0].reviewedBy,
              reviewedAt: i.mfdsReviews[0].reviewedAt.toISOString(),
            }
          : null,
        mfdsSnapshotCount: i.mfdsSnapshots.length,
        mfdsSubmittedCount: i.mfdsSnapshots.filter((s) => s.submissions.length > 0).length,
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
      occurredOn?: string | null;
      sourceDocRef?: string | null;
    };

    const lotId = (body.lotId ?? "").trim();
    const incidentType = (body.incidentType ?? "QUALITY_DEFECT").trim().toUpperCase();
    const description = (body.description ?? "").trim();
    const occurredOnStr = (body.occurredOn ?? "").trim();
    const sourceDocRef = (body.sourceDocRef ?? "").trim() || null;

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
    let occurredOnDate: Date | null = null;
    if (occurredOnStr) {
      occurredOnDate = parseIsoDateStrict(occurredOnStr);
      if (!occurredOnDate) {
        return NextResponse.json(
          { code: "INVALID_DATE", message: `발생일/인지일 형식이 올바르지 않습니다(${occurredOnStr}).` },
          { status: 400 }
        );
      }
    }

    const lot = await prisma.lot.findUnique({ where: { id: lotId } });
    if (!lot) {
      return NextResponse.json(
        { code: "LOT_NOT_FOUND", message: "LOT를 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const dateTag = kstDate(new Date()).replace(/-/g, "");
    const suffix = createHash("sha256")
      .update(`QI:${lot.id}:${incidentType}:${Date.now()}:${Math.random()}`)
      .digest("hex")
      .slice(0, 6)
      .toUpperCase();
    const incidentCode = `QI-${dateTag}-${suffix}`;

    const created = await prisma.$transaction(async (tx) => {
      const inc = await tx.unreleasedShipmentIncident.create({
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
          occurredOn: occurredOnDate,
          receivedBy: user,
          sourceDocRef,
          investigationStatus: "RECEIVED",
        },
      });
      await tx.qualityIncidentEvent.create({
        data: {
          incidentId: inc.id,
          eventType: "RECEIVED",
          fromStatus: null,
          toStatus: "RECEIVED",
          title: `사건 접수 (${incidentType})`,
          content: description,
          evidenceRef: sourceDocRef,
          recordedBy: user,
        },
      });
      return tx.unreleasedShipmentIncident.findUniqueOrThrow({
        where: { id: inc.id },
        include: { events: { orderBy: { recordedAt: "asc" } } },
      });
    });

    return NextResponse.json(
      {
        incident: {
          ...created,
          qty: created.qty !== null ? Number(created.qty) : null,
          shipDate: created.shipDate ? created.shipDate.toISOString().slice(0, 10) : null,
          occurredOn: created.occurredOn ? created.occurredOn.toISOString().slice(0, 10) : null,
          releasedAt: created.releasedAt?.toISOString() ?? null,
          resolvedAt: created.resolvedAt?.toISOString() ?? null,
          closedAt: created.closedAt?.toISOString() ?? null,
          createdAt: created.createdAt.toISOString(),
          events: created.events.map((e) => ({
            ...e,
            recordedAt: e.recordedAt.toISOString(),
          })),
        },
        recordedBy: user,
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
