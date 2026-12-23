import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { loadSerializedActualRecallCase } from "@/app/api/m7/actual-recalls/_shared";

/**
 * POST /api/m7/actual-recalls/[id]/close
 * WP-09 2차 (AC-06): 실제 회수 종결
 *
 * - 종결 여부(status="CLOSED")와 전량 회수 여부(fullyRecovered)를 각각 기록한다.
 * - 미회수 수량 또는 미확정 고객을 남긴 채 종결하는 경우 사유와 후속 조치 근거(unrecoveredDisposition)가 필수다.
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id: recallCaseId } = await context.params;
    const body = (await req.json()) as {
      closureReason?: string;
      unrecoveredDisposition?: string | null;
      evidenceRef?: string | null;
    };

    const closureReason = (body.closureReason ?? "").trim();
    const unrecoveredDisposition = (body.unrecoveredDisposition ?? "").trim() || null;

    if (!closureReason) {
      return NextResponse.json(
        { code: "CLOSURE_REASON_REQUIRED", message: "실제 회수 종결 사유를 입력하세요." },
        { status: 400 }
      );
    }

    const current = await loadSerializedActualRecallCase(recallCaseId);
    if (!current) {
      return NextResponse.json(
        { code: "RECALL_CASE_NOT_FOUND", message: "실제 회수 건을 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const fullyRecovered = current.summary.fullyRecovered;
    if (!fullyRecovered && !unrecoveredDisposition) {
      return NextResponse.json(
        {
          code: "UNRECOVERED_DISPOSITION_REQUIRED",
          message:
            "미회수 수량 또는 미확정 대상이 남아 있습니다. 미회수 사유와 후속 조치 근거를 입력해야 종결할 수 있습니다.",
        },
        { status: 400 }
      );
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.actualRecallCase.update({
        where: { id: recallCaseId },
        data: {
          status: "CLOSED",
          fullyRecovered,
          closedBy: user,
          closedAt: now,
          closureReason,
          unrecoveredDisposition,
        },
      });
      await tx.actualRecallEvent.create({
        data: {
          recallCaseId,
          customerTargetId: null,
          eventType: "CASE_CLOSED",
          note: `${closureReason}${unrecoveredDisposition ? ` · 미회수 처리: ${unrecoveredDisposition}` : ""} · 전량 회수: ${fullyRecovered ? "예" : "아니오"}`,
          evidenceRef: body.evidenceRef?.trim() || null,
          recordedBy: user,
          recordedAt: now,
        },
      });
    });

    const updated = await loadSerializedActualRecallCase(recallCaseId);
    return NextResponse.json({ recallCase: updated }, { status: 200 });
  } catch (e) {
    return toM7Response(e);
  }
}
