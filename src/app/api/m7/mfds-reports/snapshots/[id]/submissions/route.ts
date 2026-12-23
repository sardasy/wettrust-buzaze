import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { parseIsoDateStrict } from "@/app/api/m7/actual-recalls/_shared";

/**
 * POST /api/m7/mfds-reports/snapshots/[id]/submissions
 * WP-09 2차 (AC-08 · P2): 식약처 외부 제출 증빙 연결 (append-only)
 *
 * - P2: INTERNAL_REVIEW(내부 검토용 자료)에는 외부 제출 완료를 기록할 수 없다 (400 차단).
 *       최초 제출용(INITIAL_SUBMISSION) 또는 보완 제출용(SUPPLEMENTAL) 확정본만 외부 제출 가능.
 * - P2: 동일 (snapshotId, receiptNo, evidenceRef) 재전송은 중복 생성하지 않고 200 duplicate: true 반환.
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id: snapshotId } = await context.params;
    const body = (await req.json()) as {
      submittedOn?: string;
      submittedBy?: string;
      receiptNo?: string;
      evidenceRef?: string;
      note?: string | null;
    };

    const submittedOn = (body.submittedOn ?? "").trim();
    const submittedBy = (body.submittedBy ?? user).trim();
    const receiptNo = (body.receiptNo ?? "").trim();
    const evidenceRef = (body.evidenceRef ?? "").trim();

    if (!parseIsoDateStrict(submittedOn)) {
      return NextResponse.json(
        { code: "INVALID_DATE", message: "외부 제출일 형식이 올바르지 않습니다(YYYY-MM-DD)." },
        { status: 400 }
      );
    }
    if (!receiptNo || !evidenceRef) {
      return NextResponse.json(
        { code: "SUBMISSION_EVIDENCE_REQUIRED", message: "접수번호(receiptNo)와 접수 증빙(evidenceRef)을 모두 입력하세요." },
        { status: 400 }
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string; reportKind: string }[]>`
        SELECT id, "reportKind" FROM "MfdsReportSnapshot" WHERE id = ${snapshotId} FOR UPDATE
      `;
      if (locked.length === 0) {
        return {
          error: NextResponse.json(
            { code: "SNAPSHOT_NOT_FOUND", message: "확정된 보고 자료 버전을 찾을 수 없습니다." },
            { status: 404 }
          ),
        };
      }
      if (locked[0].reportKind === "INTERNAL_REVIEW") {
        return {
          error: NextResponse.json(
            {
              code: "INTERNAL_REVIEW_NOT_SUBMITTABLE",
              message:
                "내부 검토용 자료(INTERNAL_REVIEW)는 외부 제출 완료로 기록할 수 없습니다. 최초 제출용(INITIAL_SUBMISSION) 또는 보완 제출용(SUPPLEMENTAL) 확정본을 생성하세요.",
            },
            { status: 400 }
          ),
        };
      }

      // P2: 동일 접수번호+증빙 재시도 중복 방지
      const existing = await tx.mfdsSubmissionRecord.findFirst({
        where: { snapshotId, receiptNo, evidenceRef },
      });
      if (existing) {
        return { duplicate: true, submission: existing };
      }

      const submission = await tx.mfdsSubmissionRecord.create({
        data: {
          snapshotId,
          submittedOn,
          submittedBy,
          receiptNo,
          evidenceRef,
          note: body.note?.trim() || null,
          recordedBy: user,
        },
      });
      return { duplicate: false, submission };
    });

    if ("error" in result && result.error) return result.error;

    return NextResponse.json(
      {
        duplicate: result.duplicate,
        submission: {
          ...result.submission,
          recordedAt: result.submission.recordedAt.toISOString(),
        },
      },
      { status: result.duplicate ? 200 : 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
