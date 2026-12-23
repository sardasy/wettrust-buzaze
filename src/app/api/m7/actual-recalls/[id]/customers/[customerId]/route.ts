import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  isActualRecallEventType,
  isCustomerProgressStatus,
} from "@/modules/m7/recall";
import { loadSerializedActualRecallCase } from "@/app/api/m7/actual-recalls/_shared";

/**
 * POST /api/m7/actual-recalls/[id]/customers/[customerId]
 * WP-09 2차: 고객별 연락·연락실패·보유 수량 확인·수기 반품 참조·미회수 사유·진행 상태 기록
 *
 * 수기 반품(manualReturnRef/manualReturnQtyNote)은 참조와 확인 근거만 기록하며,
 * shippedQty나 confirmedTargetQty에서 절대 자동 차감하지 않는다 (AC-05).
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string; customerId: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id: recallCaseId, customerId } = await context.params;
    const body = (await req.json()) as {
      eventType?: string;
      contactChannel?: string | null;
      contactResult?: string | null;
      confirmedTargetQty?: number | null;
      manualReturnRef?: string | null;
      manualReturnQtyNote?: string | null;
      progressStatus?: string | null;
      unrecoveredReason?: string | null;
      followUpNote?: string | null;
      note?: string;
      evidenceRef?: string | null;
    };

    const eventType = (body.eventType ?? "CONTACT_ATTEMPT").trim().toUpperCase();
    const note = (body.note ?? "").trim();

    if (!isActualRecallEventType(eventType)) {
      return NextResponse.json(
        { code: "INVALID_EVENT_TYPE", message: `지원하지 않는 회수 진행 이력 유형입니다: ${eventType}` },
        { status: 400 }
      );
    }
    if (!note) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "진행 기록 내용(근거)을 입력하세요." },
        { status: 400 }
      );
    }
    if (body.progressStatus && !isCustomerProgressStatus(body.progressStatus.trim().toUpperCase())) {
      return NextResponse.json(
        { code: "INVALID_PROGRESS_STATUS", message: `지원하지 않는 고객 진행 상태입니다: ${body.progressStatus}` },
        { status: 400 }
      );
    }
    if (
      body.confirmedTargetQty !== undefined &&
      body.confirmedTargetQty !== null &&
      (!Number.isFinite(Number(body.confirmedTargetQty)) || Number(body.confirmedTargetQty) < 0)
    ) {
      return NextResponse.json(
        { code: "INVALID_QTY", message: "고객 확인 회수 대상량은 0 이상의 숫자여야 합니다." },
        { status: 400 }
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      // 회수 건 행 잠금(FOR UPDATE) + 종결 상태 변경 차단
      const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id, status FROM "ActualRecallCase" WHERE id = ${recallCaseId} FOR UPDATE
      `;
      if (locked.length === 0) {
        return {
          error: NextResponse.json(
            { code: "RECALL_CASE_NOT_FOUND", message: "실제 회수 건을 찾을 수 없습니다." },
            { status: 404 }
          ),
        };
      }
      if (locked[0].status === "CLOSED") {
        return {
          error: NextResponse.json(
            {
              code: "RECALL_CASE_CLOSED",
              message: "이미 종결된 실제 회수 건입니다. 종결 후 고객 대상량·진행 상태 변경은 재개 절차를 거쳐 기록하세요.",
            },
            { status: 409 }
          ),
        };
      }

      const target = await tx.actualRecallCustomer.findFirst({
        where: { id: customerId, recallCaseId },
      });
      if (!target) {
        return {
          error: NextResponse.json(
            { code: "TARGET_NOT_FOUND", message: "회수 대상 고객을 찾을 수 없습니다." },
            { status: 404 }
          ),
        };
      }

      const nextProgress = body.progressStatus
        ? body.progressStatus.trim().toUpperCase()
        : eventType === "CONTACT_ATTEMPT" || eventType === "CONTACT_FAILED" || eventType === "CONTACT_CONFIRMED"
          ? target.progressStatus === "WAITING_CONTACT"
            ? "CONTACTING"
            : target.progressStatus
          : eventType === "QTY_CONFIRMED"
            ? target.progressStatus === "WAITING_CONTACT" || target.progressStatus === "CONTACTING"
              ? "RECOVERING"
              : target.progressStatus
            : target.progressStatus;

      const event = await tx.actualRecallEvent.create({
        data: {
          recallCaseId,
          customerTargetId: target.id,
          eventType,
          contactChannel: body.contactChannel?.trim() || null,
          contactResult: body.contactResult?.trim() || null,
          confirmedQty:
            body.confirmedTargetQty !== undefined && body.confirmedTargetQty !== null
              ? String(body.confirmedTargetQty)
              : null,
          note,
          evidenceRef: body.evidenceRef?.trim() || null,
          recordedBy: user,
        },
      });

      await tx.actualRecallCustomer.update({
        where: { id: target.id },
        data: {
          ...(body.confirmedTargetQty !== undefined
            ? {
                confirmedTargetQty:
                  body.confirmedTargetQty === null ? null : String(body.confirmedTargetQty),
              }
            : {}),
          ...(body.manualReturnRef !== undefined
            ? { manualReturnRef: body.manualReturnRef?.trim() || null }
            : {}),
          ...(body.manualReturnQtyNote !== undefined
            ? { manualReturnQtyNote: body.manualReturnQtyNote?.trim() || null }
            : {}),
          ...(body.unrecoveredReason !== undefined
            ? { unrecoveredReason: body.unrecoveredReason?.trim() || null }
            : {}),
          ...(body.followUpNote !== undefined
            ? { followUpNote: body.followUpNote?.trim() || null }
            : {}),
          progressStatus: nextProgress,
        },
      });

      await tx.actualRecallCase.updateMany({
        where: { id: recallCaseId, status: "OPEN" },
        data: { status: "IN_PROGRESS" },
      });

      return { event };
    });

    if ("error" in result && result.error) return result.error;

    const recallCase = await loadSerializedActualRecallCase(recallCaseId);
    return NextResponse.json(
      {
        event: {
          ...result.event,
          confirmedQty: result.event.confirmedQty !== null ? Number(result.event.confirmedQty) : null,
          recordedAt: result.event.recordedAt.toISOString(),
        },
        recallCase,
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
