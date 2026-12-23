import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { computeActualRecallSummary } from "@/modules/m7/recall";
import { loadSerializedActualRecallCase } from "@/app/api/m7/actual-recalls/_shared";

/**
 * POST /api/m7/actual-recalls/[id]/close
 * WP-09 2차 (AC-06 · P1-2): 실제 회수 종결 (FOR UPDATE 행 잠금 트랜잭션 내부에서 최종 판정)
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

    const result = await prisma.$transaction(async (tx) => {
      // P1-2: 입고·정정과 동일한 회수 건 행 잠금으로 직렬화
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
            { code: "ALREADY_CLOSED", message: "이미 종결된 실제 회수 건입니다." },
            { status: 409 }
          ),
        };
      }

      const [customers, receipts] = await Promise.all([
        tx.actualRecallCustomer.findMany({ where: { recallCaseId } }),
        tx.actualRecallReceipt.findMany({ where: { recallCaseId } }),
      ]);

      const summary = computeActualRecallSummary(
        customers.map((cu) => ({
          id: cu.id,
          customerCode: cu.customerCode,
          customerName: cu.customerName,
          unit: cu.unit,
          shippedQty: Number(cu.shippedQty),
          confirmedTargetQty: cu.confirmedTargetQty !== null ? Number(cu.confirmedTargetQty) : null,
          manualReturnRef: cu.manualReturnRef,
          manualReturnQtyNote: cu.manualReturnQtyNote,
          contactable: cu.contactable,
          contactStatus: cu.contactStatus,
          progressStatus: cu.progressStatus,
          active: cu.active,
        })),
        receipts.map((r) => ({
          id: r.id,
          customerTargetId: r.customerTargetId,
          qty: Number(r.qty),
          unit: r.unit,
          isException: r.isException,
          correctionOfId: r.correctionOfId,
        }))
      );

      const fullyRecovered = summary.fullyRecovered;
      if (!fullyRecovered && !unrecoveredDisposition) {
        return {
          error: NextResponse.json(
            {
              code: "UNRECOVERED_DISPOSITION_REQUIRED",
              message:
                "미회수 수량 또는 미확정 대상이 남아 있습니다. 미회수 사유와 후속 조치 근거를 입력해야 종결할 수 있습니다.",
            },
            { status: 400 }
          ),
        };
      }

      const now = new Date();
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

      return { ok: true };
    });

    if ("error" in result && result.error) return result.error;

    const updated = await loadSerializedActualRecallCase(recallCaseId);
    return NextResponse.json({ recallCase: updated }, { status: 200 });
  } catch (e) {
    return toM7Response(e);
  }
}
