import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  canTransitionInvestigationStatus,
  isInvestigationStatus,
  isQualityIncidentEventType,
  validateIncidentClosure,
  type InvestigationStatus,
} from "@/modules/m7/quality-incident";

/**
 * POST /api/m7/unreleased-incidents/[id]/events
 * WP-09 2차: 품질사건 조사·제조소 회신·시정조치·종결·재개·정정 이력 기록 (append-only)
 *
 * - AC-01: WP-08A 출하 게이트 `status`는 절대 변경하지 않는다.
 * - P1-4: 사건 행 FOR UPDATE 직렬화 + 종결 필드(`closedBy`, `closedAt`, `closureReason`)는
 *         실제 종결 전이(non-CLOSED -> CLOSED)에서만 갱신한다. 종결 후 일반 메모가 `closureReason`을 덮어쓰지 않는다.
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const body = (await req.json()) as {
      eventType?: string;
      nextStatus?: string | null;
      title?: string;
      content?: string;
      assignee?: string | null;
      dueDate?: string | null;
      evidenceRef?: string | null;
      impactScopeSummary?: string | null;
      investigationSummary?: string | null;
      actionSummary?: string | null;
      unresolvedDisposition?: string | null;
      closureReason?: string | null;
    };

    const eventType = (body.eventType ?? "INVESTIGATION_NOTE").trim().toUpperCase();
    const content = (body.content ?? "").trim();
    const title = (body.title ?? "").trim() || eventType;

    if (!isQualityIncidentEventType(eventType)) {
      return NextResponse.json(
        { code: "INVALID_EVENT_TYPE", message: `지원하지 않는 사건 이력 유형입니다: ${eventType}` },
        { status: 400 }
      );
    }
    if (!content) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "기록 내용(근거/사유)을 입력하세요." },
        { status: 400 }
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      // P1-4: 동시 상태 전이 직렬화
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "UnreleasedShipmentIncident" WHERE id = ${id} FOR UPDATE
      `;
      if (locked.length === 0) {
        return {
          error: NextResponse.json(
            { code: "INCIDENT_NOT_FOUND", message: "품질사건을 찾을 수 없습니다." },
            { status: 404 }
          ),
        };
      }

      const incident = await tx.unreleasedShipmentIncident.findUniqueOrThrow({
        where: { id },
        include: {
          actualRecallCases: {
            select: { id: true, recallNo: true, status: true, fullyRecovered: true },
          },
        },
      });

      const currentStatus = (
        isInvestigationStatus(incident.investigationStatus)
          ? incident.investigationStatus
          : "RECEIVED"
      ) as InvestigationStatus;

      let targetStatus: InvestigationStatus = currentStatus;
      if (eventType === "CLOSED") {
        targetStatus = "CLOSED";
      } else if (eventType === "REOPENED") {
        targetStatus = "REOPENED";
      } else if (body.nextStatus?.trim()) {
        const requested = body.nextStatus.trim().toUpperCase();
        if (!isInvestigationStatus(requested)) {
          return {
            error: NextResponse.json(
              { code: "INVALID_STATUS", message: `지원하지 않는 조사 상태입니다: ${requested}` },
              { status: 400 }
            ),
          };
        }
        targetStatus = requested;
      }

      if (!canTransitionInvestigationStatus(currentStatus, targetStatus)) {
        return {
          error: NextResponse.json(
            {
              code: "INVALID_STATUS_TRANSITION",
              message: `조사 상태를 ${currentStatus}에서 ${targetStatus}(으)로 변경할 수 없습니다.`,
            },
            { status: 400 }
          ),
        };
      }

      // P1-4: 이미 종결된 사건에서 다시 CLOSED 이벤트를 중복 생성하는 것도 차단
      if (eventType === "CLOSED" && currentStatus === "CLOSED") {
        return {
          error: NextResponse.json(
            {
              code: "ALREADY_CLOSED",
              message: "이미 종결된 사건입니다. 재검토가 필요하면 먼저 재개(REOPENED)하세요.",
            },
            { status: 409 }
          ),
        };
      }

      const isClosingTransition = targetStatus === "CLOSED" && currentStatus !== "CLOSED";

      const nextImpact =
        body.impactScopeSummary !== undefined
          ? body.impactScopeSummary?.trim() || null
          : incident.impactScopeSummary;
      const nextInvestigation =
        body.investigationSummary !== undefined
          ? body.investigationSummary?.trim() || null
          : incident.investigationSummary;
      const nextAction =
        body.actionSummary !== undefined
          ? body.actionSummary?.trim() || null
          : incident.actionSummary;
      const nextUnresolved =
        body.unresolvedDisposition !== undefined
          ? body.unresolvedDisposition?.trim() || null
          : incident.unresolvedDisposition;

      // P1-4: 종결 사유는 실제 종결 전이에서만 계산·갱신 (종결 후 일반 메모가 덮어쓰지 않음!)
      const nextClosureReason = isClosingTransition
        ? (body.closureReason ?? content).trim()
        : incident.closureReason;

      if (isClosingTransition) {
        const openRecallCount = incident.actualRecallCases.filter((r) => r.status !== "CLOSED").length;
        const missing = validateIncidentClosure({
          impactScopeSummary: nextImpact,
          investigationSummary: nextInvestigation,
          actionSummary: nextAction,
          unresolvedDisposition: nextUnresolved,
          closureReason: nextClosureReason,
          openActualRecallCount: openRecallCount,
        });
        if (missing.length > 0) {
          return {
            error: NextResponse.json(
              {
                code: "CLOSURE_CRITERIA_MISSING",
                message: `사건 종결 필수 근거가 누락되었습니다: ${missing.join(", ")}`,
                missing,
              },
              { status: 400 }
            ),
          };
        }
      }

      const now = new Date();
      const event = await tx.qualityIncidentEvent.create({
        data: {
          incidentId: incident.id,
          eventType,
          fromStatus: currentStatus,
          toStatus: targetStatus,
          title,
          content,
          assignee: body.assignee?.trim() || null,
          dueDate: body.dueDate?.trim() || null,
          evidenceRef: body.evidenceRef?.trim() || null,
          metadataJson: isClosingTransition
            ? {
                impactScopeSummary: nextImpact,
                investigationSummary: nextInvestigation,
                actionSummary: nextAction,
                unresolvedDisposition: nextUnresolved,
                closureReason: nextClosureReason,
                linkedRecallCount: incident.actualRecallCases.length,
              }
            : undefined,
          recordedBy: user,
          recordedAt: now,
        },
      });

      const updated = await tx.unreleasedShipmentIncident.update({
        where: { id: incident.id },
        data: {
          // 주의: WP-08A 출하 게이트 `status` 필드는 절대 수정하지 않음!
          investigationStatus: targetStatus,
          impactScopeSummary: nextImpact,
          investigationSummary: nextInvestigation,
          actionSummary: nextAction,
          unresolvedDisposition: nextUnresolved,
          ...(isClosingTransition
            ? { closedBy: user, closedAt: now, closureReason: nextClosureReason }
            : {}),
        },
        include: {
          events: { orderBy: [{ recordedAt: "asc" }, { id: "asc" }] },
        },
      });

      return { event, updated };
    });

    if ("error" in result && result.error) return result.error;

    return NextResponse.json(
      {
        event: {
          ...result.event,
          recordedAt: result.event.recordedAt.toISOString(),
        },
        incident: {
          id: result.updated.id,
          incidentCode: result.updated.incidentCode,
          status: result.updated.status, // WP-08A gate status preserved
          investigationStatus: result.updated.investigationStatus,
          impactScopeSummary: result.updated.impactScopeSummary,
          investigationSummary: result.updated.investigationSummary,
          actionSummary: result.updated.actionSummary,
          unresolvedDisposition: result.updated.unresolvedDisposition,
          closedBy: result.updated.closedBy,
          closedAt: result.updated.closedAt?.toISOString() ?? null,
          closureReason: result.updated.closureReason,
          events: result.updated.events.map((e) => ({
            ...e,
            recordedAt: e.recordedAt.toISOString(),
          })),
        },
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
