import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { isMfdsDetermination } from "@/modules/m7/recall";

/**
 * POST /api/m7/mfds-reports/reviews
 * WP-09 2차 (AC-08): 식약처 신고 대상 검토 기록 (append-only)
 */
export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json()) as {
      incidentId?: string;
      recallCaseId?: string | null;
      determination?: string;
      productCategory?: string | null;
      formReference?: string | null;
      dueDate?: string | null;
      dueDateBasis?: string | null;
      rationale?: string;
    };

    const incidentId = (body.incidentId ?? "").trim();
    const determination = (body.determination ?? "NEEDS_REVIEW").trim().toUpperCase();
    const rationale = (body.rationale ?? "").trim();

    if (!incidentId || !rationale) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "사건과 신고 검토 판단 근거를 입력하세요." },
        { status: 400 }
      );
    }
    if (!isMfdsDetermination(determination)) {
      return NextResponse.json(
        { code: "INVALID_DETERMINATION", message: `지원하지 않는 신고 검토 구분입니다: ${determination}` },
        { status: 400 }
      );
    }
    if (body.dueDate?.trim() && !body.dueDateBasis?.trim()) {
      return NextResponse.json(
        { code: "DUE_DATE_BASIS_REQUIRED", message: "신고 기한을 입력할 때는 기한 확인 근거(dueDateBasis)를 함께 입력해야 합니다." },
        { status: 400 }
      );
    }

    const incident = await prisma.unreleasedShipmentIncident.findUnique({ where: { id: incidentId } });
    if (!incident) {
      return NextResponse.json(
        { code: "INCIDENT_NOT_FOUND", message: "품질사건을 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const created = await prisma.mfdsReportReview.create({
      data: {
        incidentId,
        recallCaseId: body.recallCaseId?.trim() || null,
        determination,
        productCategory: body.productCategory?.trim() || null,
        formReference: body.formReference?.trim() || null,
        dueDate: body.dueDate?.trim() || null,
        dueDateBasis: body.dueDateBasis?.trim() || null,
        rationale,
        reviewedBy: user,
      },
    });

    return NextResponse.json(
      {
        review: {
          ...created,
          reviewedAt: created.reviewedAt.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
