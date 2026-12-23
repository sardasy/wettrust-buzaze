import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  buildMfdsSnapshotCanonicalString,
  computeActualRecallSummary,
  isMfdsReportKind,
  MFDS_SCOPE_LIMITATIONS,
  type MfdsReportKind,
  type MfdsSnapshotPayload,
} from "@/modules/m7/recall";

/**
 * POST /api/m7/mfds-reports/snapshots
 * WP-09 2차 (AC-07 · AC-08 · P1-6): 식약처 보고 근거 자료 확정본(버전 1, 2, ...) 생성 (append-only)
 *
 * - P1-6: 지정한 recallCaseId가 존재하지 않거나 해당 사건 소속이 아니면 404 RECALL_CASE_NOT_FOUND 차단.
 *         선택한 회수 건과 일치하는 신고 검토를 우선 매핑하고, 사용한 reviewId를 스냅숏에 고정 저장.
 * - 자료 확정(status="CONFIRMED")만으로는 제출 완료가 되지 않는다(submitted=false).
 */
export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json()) as {
      incidentId?: string;
      recallCaseId?: string | null;
      reviewId?: string | null;
      reportKind?: string;
      note?: string | null;
    };

    const incidentId = (body.incidentId ?? "").trim();
    const requestedRecallCaseId = body.recallCaseId?.trim() || null;
    const requestedReviewId = body.reviewId?.trim() || null;
    const rawKind = (body.reportKind ?? "INTERNAL_REVIEW").trim().toUpperCase();

    if (!incidentId) {
      return NextResponse.json(
        { code: "INCIDENT_REQUIRED", message: "보고 자료를 생성할 품질사건을 선택하세요." },
        { status: 400 }
      );
    }
    if (!isMfdsReportKind(rawKind)) {
      return NextResponse.json(
        { code: "INVALID_REPORT_KIND", message: `지원하지 않는 보고 자료 구분입니다: ${rawKind}` },
        { status: 400 }
      );
    }
    const reportKind = rawKind as MfdsReportKind;

    const created = await prisma.$transaction(async (tx) => {
      const incident = await tx.unreleasedShipmentIncident.findUnique({
        where: { id: incidentId },
        include: {
          lot: {
            include: {
              decisions: { orderBy: [{ decidedAt: "desc" }, { id: "desc" }], take: 1 },
              evidences: { orderBy: { uploadedAt: "asc" } },
            },
          },
          events: { orderBy: [{ recordedAt: "asc" }, { id: "asc" }] },
          mfdsReviews: { orderBy: { reviewedAt: "desc" } },
          actualRecallCases: {
            orderBy: { initiatedAt: "desc" },
            include: {
              customers: { where: { active: true }, orderBy: { createdAt: "asc" } },
              receipts: true,
            },
          },
          mfdsSnapshots: {
            orderBy: { versionNo: "desc" },
            take: 1,
            select: { versionNo: true },
          },
        },
      });
      if (!incident) {
        return {
          error: NextResponse.json(
            { code: "INCIDENT_NOT_FOUND", message: "품질사건을 찾을 수 없습니다." },
            { status: 404 }
          ),
        };
      }

      // P1-6: 지정된 recallCaseId 소속 검증 (존재하지 않거나 타 사건 회수 건이면 404 차단!)
      let recallCase = incident.actualRecallCases[0] ?? null;
      if (requestedRecallCaseId) {
        const matchedCase = incident.actualRecallCases.find((r) => r.id === requestedRecallCaseId);
        if (!matchedCase) {
          return {
            error: NextResponse.json(
              {
                code: "RECALL_CASE_NOT_FOUND",
                message: "지정한 실제 회수 건이 존재하지 않거나 해당 품질사건에 속하지 않습니다.",
              },
              { status: 404 }
            ),
          };
        }
        recallCase = matchedCase;
      }

      // P1-6: 선택한 회수 건과 일치하는 신고 검토 매핑 (명시 reviewId 검증 포함)
      let selectedReview = null as (typeof incident.mfdsReviews)[number] | null;
      if (requestedReviewId) {
        const matchedReview = incident.mfdsReviews.find((rv) => rv.id === requestedReviewId);
        if (!matchedReview) {
          return {
            error: NextResponse.json(
              {
                code: "REVIEW_NOT_FOUND",
                message: "지정한 신고 검토 기록이 해당 품질사건에 존재하지 않습니다.",
              },
              { status: 404 }
            ),
          };
        }
        if (recallCase && matchedReview.recallCaseId && matchedReview.recallCaseId !== recallCase.id) {
          return {
            error: NextResponse.json(
              {
                code: "REVIEW_RECALL_MISMATCH",
                message: "지정한 신고 검토 기록이 선택한 실제 회수 건과 일치하지 않습니다.",
              },
              { status: 400 }
            ),
          };
        }
        selectedReview = matchedReview;
      } else if (recallCase) {
        selectedReview =
          incident.mfdsReviews.find((rv) => rv.recallCaseId === recallCase.id) ??
          incident.mfdsReviews.find((rv) => rv.recallCaseId === null) ??
          null;
      } else {
        selectedReview = incident.mfdsReviews.find((rv) => rv.recallCaseId === null) ?? incident.mfdsReviews[0] ?? null;
      }

      let actualRecallSection: MfdsSnapshotPayload["actualRecall"] = null;
      if (recallCase) {
        const computed = computeActualRecallSummary(
          recallCase.customers.map((cu) => ({
            id: cu.id,
            customerCode: cu.customerCode,
            customerName: cu.customerName,
            unit: cu.unit,
            shippedQty: Number(cu.shippedQty),
            confirmedTargetQty:
              cu.confirmedTargetQty !== null ? Number(cu.confirmedTargetQty) : null,
            manualReturnRef: cu.manualReturnRef,
            manualReturnQtyNote: cu.manualReturnQtyNote,
            contactable: cu.contactable,
            contactStatus: cu.contactStatus,
            progressStatus: cu.progressStatus,
            active: cu.active,
          })),
          recallCase.receipts.map((r) => ({
            id: r.id,
            customerTargetId: r.customerTargetId,
            qty: Number(r.qty),
            unit: r.unit,
            isException: r.isException,
            correctionOfId: r.correctionOfId,
          }))
        );
        const byId = new Map(computed.customerMetrics.map((m) => [m.customerId, m]));

        actualRecallSection = {
          id: recallCase.id,
          recallNo: recallCase.recallNo,
          status: recallCase.status,
          fullyRecovered: computed.fullyRecovered,
          initiatedOn: recallCase.initiatedOn,
          scopeAsOfDate: recallCase.scopeAsOfDate,
          unitSummaries: computed.unitSummaries.map((u) => ({
            unit: u.unit,
            totalShippedQty: u.totalShippedQty,
            confirmedTargetQty: u.confirmedTargetQty,
            effectiveRecoveredQty: u.effectiveRecoveredQty,
            unrecoveredQty: u.unrecoveredQty,
            unconfirmedTargetCustomerCount: u.unconfirmedTargetCustomerCount,
          })),
          customers: recallCase.customers.map((cu) => {
            const m = byId.get(cu.id);
            return {
              customerCode: cu.customerCode,
              customerName: cu.customerName,
              unit: cu.unit,
              shippedQty: Number(cu.shippedQty),
              confirmedTargetQty:
                cu.confirmedTargetQty !== null ? Number(cu.confirmedTargetQty) : null,
              effectiveRecoveredQty: m?.effectiveRecoveredQty ?? 0,
              unrecoveredQty: m?.unrecoveredQty ?? null,
              manualReturnRef: cu.manualReturnRef,
              manualReturnQtyNote: cu.manualReturnQtyNote,
              progressStatus: cu.progressStatus,
              unrecoveredReason: cu.unrecoveredReason,
            };
          }),
        };
      }

      const now = new Date();
      const latestDec = incident.lot?.decisions[0] ?? null;

      const payload: MfdsSnapshotPayload = {
        schemaVersion: "wp09-mfds-v1",
        asOfAt: now.toISOString(),
        reportKind,
        scopeLimitations: MFDS_SCOPE_LIMITATIONS,
        incident: {
          id: incident.id,
          incidentCode: incident.incidentCode,
          incidentType: incident.incidentType,
          manufacturerCode: incident.manufacturerCode,
          itemCode: incident.itemCode,
          normalizedLotNo: incident.lot?.normalizedLotNo ?? incident.lotNoRaw,
          occurredOn: incident.occurredOn ? incident.occurredOn.toISOString().slice(0, 10) : null,
          description: incident.description,
          gateStatus: incident.status,
          investigationStatus: incident.investigationStatus,
          impactScopeSummary: incident.impactScopeSummary,
          investigationSummary: incident.investigationSummary,
          actionSummary: incident.actionSummary,
          unresolvedDisposition: incident.unresolvedDisposition,
        },
        marketRelease: {
          latestDecision: latestDec?.decision ?? null,
          decidedAt: latestDec?.decidedAt.toISOString() ?? null,
          decidedByName: latestDec?.decidedByName ?? null,
          evidenceRefs: (incident.lot?.evidences ?? []).map(
            (ev) => ev.storagePath || ev.fileName
          ),
        },
        review: selectedReview
          ? {
              determination: selectedReview.determination,
              productCategory: selectedReview.productCategory,
              formReference: selectedReview.formReference,
              dueDate: selectedReview.dueDate,
              dueDateBasis: selectedReview.dueDateBasis,
              rationale: selectedReview.rationale,
              reviewedBy: selectedReview.reviewedBy,
              reviewedAt: selectedReview.reviewedAt.toISOString(),
            }
          : null,
        actualRecall: actualRecallSection,
        actionHistory: incident.events.map((e) => ({
          eventType: e.eventType,
          title: e.title,
          content: e.content,
          evidenceRef: e.evidenceRef,
          recordedBy: e.recordedBy,
          recordedAt: e.recordedAt.toISOString(),
        })),
      };

      const nextVersionNo = (incident.mfdsSnapshots[0]?.versionNo ?? 0) + 1;
      const snapshotHash = createHash("sha256")
        .update(buildMfdsSnapshotCanonicalString(payload))
        .digest("hex");

      const snap = await tx.mfdsReportSnapshot.create({
        data: {
          incidentId: incident.id,
          recallCaseId: recallCase?.id ?? null,
          reviewId: selectedReview?.id ?? null,
          versionNo: nextVersionNo,
          reportKind,
          status: "CONFIRMED",
          asOfAt: now,
          snapshotHash,
          payloadJson: payload as unknown as object,
          note: body.note?.trim() || null,
          createdBy: user,
          createdAt: now,
        },
      });

      return { snap };
    });

    if ("error" in created && created.error) return created.error;

    return NextResponse.json(
      {
        snapshot: {
          id: created.snap.id,
          incidentId: created.snap.incidentId,
          recallCaseId: created.snap.recallCaseId,
          reviewId: created.snap.reviewId,
          versionNo: created.snap.versionNo,
          reportKind: created.snap.reportKind,
          status: created.snap.status,
          submitted: false,
          asOfAt: created.snap.asOfAt.toISOString(),
          snapshotHash: created.snap.snapshotHash,
          payload: created.snap.payloadJson,
          note: created.snap.note,
          createdBy: created.snap.createdBy,
          createdAt: created.snap.createdAt.toISOString(),
          submissions: [],
        },
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
