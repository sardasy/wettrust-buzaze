import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { parseIsoDateStrict } from "@/app/api/m7/actual-recalls/_shared";

/**
 * POST /api/m7/mfds-reports/snapshots/[id]/submissions
 * WP-09 2차 (AC-08): 식약처 외부 제출 증빙 연결 (append-only)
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

    const snap = await prisma.mfdsReportSnapshot.findUnique({ where: { id: snapshotId } });
    if (!snap) {
      return NextResponse.json(
        { code: "SNAPSHOT_NOT_FOUND", message: "확정된 보고 자료 버전을 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const submission = await prisma.mfdsSubmissionRecord.create({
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

    return NextResponse.json(
      {
        submission: {
          ...submission,
          recordedAt: submission.recordedAt.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
