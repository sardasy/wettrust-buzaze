import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  loadLotRecallTargetsAsOf,
  loadSerializedActualRecallCase,
  parseIsoDateStrict,
  serializeActualRecallCase,
} from "./_shared";
import { kstDate } from "@/modules/m7/shared/time";

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);
    const incidentId = url.searchParams.get("incidentId")?.trim() || "";
    const lotId = url.searchParams.get("lotId")?.trim() || "";

    const cases = await prisma.actualRecallCase.findMany({
      where: {
        ...(incidentId ? { incidentId } : {}),
        ...(lotId ? { lotId } : {}),
      },
      orderBy: [{ initiatedAt: "desc" }],
      take: 50,
      include: {
        incident: { select: { id: true, incidentCode: true, incidentType: true, investigationStatus: true } },
        sourceMockRun: { select: { id: true, recallNo: true, asOfDate: true } },
        customers: { orderBy: [{ active: "desc" }, { createdAt: "asc" }] },
        events: { orderBy: [{ recordedAt: "asc" }, { id: "asc" }] },
        receipts: { orderBy: [{ receivedOn: "asc" }, { recordedAt: "asc" }] },
        scopeChanges: { orderBy: [{ changedAt: "asc" }, { id: "asc" }] },
      },
    });

    return NextResponse.json({
      cases: cases.map(serializeActualRecallCase),
    });
  } catch (e) {
    return toM7Response(e);
  }
}

/**
 * POST /api/m7/actual-recalls
 * WP-09 2차: 품질사건에서 실제 회수 개시 (최초 범위 스냅숏 보존 + idempotencyKey 중복 방지)
 */
export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json()) as {
      incidentId?: string;
      lotId?: string;
      sourceMockRunId?: string | null;
      initiatedOn?: string;
      scopeAsOfDate?: string;
      initiationReason?: string;
      idempotencyKey?: string;
    };

    const incidentId = (body.incidentId ?? "").trim();
    const initiationReason = (body.initiationReason ?? "").trim();
    const initiatedOn = (body.initiatedOn ?? kstDate(new Date())).trim();
    const scopeAsOfDate = (body.scopeAsOfDate ?? initiatedOn).trim();
    const idempotencyKey = (body.idempotencyKey ?? "").trim() || randomUUID();

    if (!incidentId || !initiationReason) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "연결 품질사건과 실제 회수 개시 근거를 입력하세요." },
        { status: 400 }
      );
    }
    if (!parseIsoDateStrict(initiatedOn) || !parseIsoDateStrict(scopeAsOfDate)) {
      return NextResponse.json(
        { code: "INVALID_DATE", message: "개시일 또는 범위 기준일 형식이 올바르지 않습니다(YYYY-MM-DD)." },
        { status: 400 }
      );
    }

    // Retry deduplication (AC-09)
    const existingByKey = await prisma.actualRecallCase.findUnique({
      where: { idempotencyKey },
    });
    if (existingByKey) {
      const serialized = await loadSerializedActualRecallCase(existingByKey.id);
      return NextResponse.json({ duplicate: true, recallCase: serialized }, { status: 200 });
    }

    const incident = await prisma.unreleasedShipmentIncident.findUnique({
      where: { id: incidentId },
    });
    if (!incident) {
      return NextResponse.json(
        { code: "INCIDENT_NOT_FOUND", message: "연결할 품질사건을 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const lotId = (body.lotId ?? incident.lotId ?? "").trim();
    if (!lotId) {
      return NextResponse.json(
        { code: "LOT_REQUIRED", message: "대상 LOT를 선택하세요." },
        { status: 400 }
      );
    }

    const loaded = await loadLotRecallTargetsAsOf(lotId, scopeAsOfDate);
    if (!loaded) {
      return NextResponse.json(
        { code: "LOT_NOT_FOUND", message: "대상 LOT를 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const { lot, computed } = loaded;
    if (computed.targets.length === 0) {
      const earliestShipment = await prisma.shipmentLine.findFirst({
        where: { lotId: lot.id, qty: { gt: 0 } },
        orderBy: { shipDate: "asc" },
        select: { shipDate: true },
      });
      const earliestHint = earliestShipment
        ? ` 이 LOT의 최초 출하일은 ${earliestShipment.shipDate.toISOString().slice(0, 10)}입니다.`
        : " 이 LOT에 등록된 출하 내역이 없습니다.";
      return NextResponse.json(
        {
          code: "NO_RECALL_TARGETS",
          message: `범위 기준일(${scopeAsOfDate}) 기준 출하 대상 거래처가 0곳이어서 실제 회수를 개시할 수 없습니다.${earliestHint}`,
        },
        { status: 409 }
      );
    }
    const dateTag = initiatedOn.replace(/-/g, "");
    const suffix = createHash("sha256")
      .update(`ACT:${incident.id}:${lot.id}:${idempotencyKey}`)
      .digest("hex")
      .slice(0, 6)
      .toUpperCase();
    const recallNo = `ACT-${dateTag}-${suffix}`;

    const initialScopeSnapshot = {
      capturedAt: new Date().toISOString(),
      scopeAsOfDate,
      unitSummaries: computed.unitSummaries,
      targets: computed.targets.map((t) => ({
        customerCode: t.customerCode,
        customerName: t.customerName,
        unit: t.unit,
        shippedQty: t.shippedQty,
        shipmentLineCount: t.shipmentLineCount,
        sourceLines: t.sourceLines,
      })),
    };

    const createdId = await prisma.$transaction(async (tx) => {
      const created = await tx.actualRecallCase.create({
        data: {
          recallNo,
          idempotencyKey,
          incidentId: incident.id,
          sourceMockRunId: body.sourceMockRunId?.trim() || null,
          lotId: lot.id,
          manufacturerCode: lot.manufacturerCode,
          itemCode: lot.itemCode,
          normalizedLotNo: lot.normalizedLotNo,
          initiatedOn,
          scopeAsOfDate,
          initialScopeSnapshotJson: initialScopeSnapshot as unknown as object,
          status: "OPEN",
          fullyRecovered: false,
          initiationReason,
          initiatedBy: user,
          customers: {
            create: computed.targets.map((t) => ({
              customerCode: t.customerCode,
              customerName: t.customerName,
              unit: t.unit,
              shippedQty: String(t.shippedQty),
              sourceLinesJson: t.sourceLines as unknown as object,
              confirmedTargetQty: null, // 고객 확인 전 미확정!
              contactable: t.contactable,
              contactStatus: t.contactable ? "REGISTERED" : "UNREGISTERED",
              contactSummary: t.contactSummary,
              progressStatus: "WAITING_CONTACT",
              active: true,
            })),
          },
        },
      });

      await tx.qualityIncidentEvent.create({
        data: {
          incidentId: incident.id,
          eventType: "INVESTIGATION_NOTE",
          fromStatus: incident.investigationStatus,
          toStatus: incident.investigationStatus,
          title: `실제 회수 개시 (${recallNo})`,
          content: `${initiationReason} · 범위 기준일 ${scopeAsOfDate} · 대상 ${computed.targets.length}건`,
          evidenceRef: recallNo,
          recordedBy: user,
        },
      });

      return created.id;
    });

    const serialized = await loadSerializedActualRecallCase(createdId);
    return NextResponse.json({ duplicate: false, recallCase: serialized }, { status: 201 });
  } catch (e) {
    return toM7Response(e);
  }
}
