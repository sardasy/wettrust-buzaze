import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);
    const incidentId = url.searchParams.get("incidentId")?.trim() || "";

    const [reviews, snapshots] = await Promise.all([
      prisma.mfdsReportReview.findMany({
        where: incidentId ? { incidentId } : {},
        orderBy: [{ reviewedAt: "desc" }],
        take: 100,
        include: {
          incident: { select: { incidentCode: true, itemCode: true, manufacturerCode: true } },
          recallCase: { select: { recallNo: true } },
        },
      }),
      prisma.mfdsReportSnapshot.findMany({
        where: incidentId ? { incidentId } : {},
        orderBy: [{ incidentId: "asc" }, { versionNo: "desc" }],
        take: 100,
        include: {
          incident: { select: { incidentCode: true, itemCode: true, manufacturerCode: true } },
          recallCase: { select: { recallNo: true } },
          submissions: { orderBy: [{ recordedAt: "desc" }] },
        },
      }),
    ]);

    return NextResponse.json({
      reviews: reviews.map((r) => ({
        id: r.id,
        incidentId: r.incidentId,
        incidentCode: r.incident.incidentCode,
        recallCaseId: r.recallCaseId,
        recallNo: r.recallCase?.recallNo ?? null,
        determination: r.determination,
        productCategory: r.productCategory,
        formReference: r.formReference,
        dueDate: r.dueDate,
        dueDateBasis: r.dueDateBasis,
        rationale: r.rationale,
        reviewedBy: r.reviewedBy,
        reviewedAt: r.reviewedAt.toISOString(),
      })),
      snapshots: snapshots.map((s) => ({
        id: s.id,
        incidentId: s.incidentId,
        incidentCode: s.incident.incidentCode,
        recallCaseId: s.recallCaseId,
        reviewId: s.reviewId,
        recallNo: s.recallCase?.recallNo ?? null,
        versionNo: s.versionNo,
        reportKind: s.reportKind,
        status: s.status,
        submittable: s.reportKind !== "INTERNAL_REVIEW",
        submitted: s.reportKind !== "INTERNAL_REVIEW" && s.submissions.length > 0,
        asOfAt: s.asOfAt.toISOString(),
        snapshotHash: s.snapshotHash,
        payload: s.payloadJson,
        note: s.note,
        createdBy: s.createdBy,
        createdAt: s.createdAt.toISOString(),
        submissions: s.submissions.map((sub) => ({
          id: sub.id,
          submittedOn: sub.submittedOn,
          submittedBy: sub.submittedBy,
          receiptNo: sub.receiptNo,
          evidenceRef: sub.evidenceRef,
          note: sub.note,
          recordedBy: sub.recordedBy,
          recordedAt: sub.recordedAt.toISOString(),
        })),
      })),
    });
  } catch (e) {
    return toM7Response(e);
  }
}
