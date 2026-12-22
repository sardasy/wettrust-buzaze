import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { computeCompletedQtyByLotIds } from "@/modules/m7/release/infra/service";
import { UNIMPLEMENTED_TRACE_STAGES } from "@/modules/m7/release/rules";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id: lotId } = await context.params;
    const lot = await prisma.lot.findUnique({
      where: { id: lotId },
      include: {
        evidences: { orderBy: { uploadedAt: "asc" } },
        decisions: { orderBy: [{ decidedAt: "asc" }, { id: "asc" }] },
        shipmentLines: {
          orderBy: { shipDate: "asc" },
          include: {
            batch: { select: { id: true, fileName: true, batchKind: true } },
            exportLines: {
              include: {
                exportLog: { select: { id: true, fileName: true, exportedAt: true, exportedBy: true } },
                releaseDecision: { select: { id: true, decision: true, decidedAt: true } },
              },
            },
          },
        },
        incidents: { orderBy: { createdAt: "asc" } },
        recallRuns: {
          orderBy: { createdAt: "asc" },
          include: { targets: { select: { id: true } } },
        },
      },
    });

    if (!lot) {
      return NextResponse.json(
        { code: "LOT_NOT_FOUND", message: "LOT를 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const [completions, qaRecords, notices, completedMap] = await Promise.all([
      prisma.productionCompletion.findMany({
        where: {
          OR: [
            { lotId: lot.id },
            {
              lotId: null,
              lotNo: { equals: lot.normalizedLotNo, mode: "insensitive" },
              poLine: { finishedItemId: lot.itemCode },
            },
          ],
        },
        include: {
          poLine: {
            include: {
              order: {
                select: {
                  orderNo: true,
                  manufacturer: { select: { code: true, name: true } },
                },
              },
            },
          },
        },
        orderBy: { completedOn: "asc" },
      }),
      prisma.qualityInspectionRecord.findMany({
        where: {
          manufacturerCode: lot.manufacturerCode,
          itemCode: lot.itemCode,
          lotNo: { equals: lot.normalizedLotNo, mode: "insensitive" },
        },
        orderBy: { inspectedOn: "asc" },
      }),
      prisma.releaseNotice.findMany({
        where: { manufacturerCode: lot.manufacturerCode },
        orderBy: { generatedAt: "asc" },
      }),
      computeCompletedQtyByLotIds(prisma, [lot.id]),
    ]);

    const matchingNotices = notices.filter(
      (n) => Array.isArray(n.lotIdsJson) && (n.lotIdsJson as string[]).includes(lot.id)
    );

    const latestDecision = lot.decisions[lot.decisions.length - 1] ?? null;
    const totalShippedQty = lot.shipmentLines.reduce((s, l) => s + Number(l.qty), 0);
    const totalCompletedQty = completedMap.get(lot.id) ?? 0;

    return NextResponse.json({
      lot: {
        id: lot.id,
        manufacturerCode: lot.manufacturerCode,
        itemCode: lot.itemCode,
        rawLotNo: lot.rawLotNo,
        normalizedLotNo: lot.normalizedLotNo,
        totalCompletedQty,
        totalShippedQty,
        shippedExceedsCompleted:
          totalCompletedQty > 0 && totalShippedQty > totalCompletedQty,
        leadingZeroWarning: lot.leadingZeroWarning,
        latestDecision: latestDecision
          ? {
              id: latestDecision.id,
              decision: latestDecision.decision,
              reason: latestDecision.reason,
              decidedByName: latestDecision.decidedByName,
              decidedAt: latestDecision.decidedAt.toISOString(),
            }
          : null,
      },
      stages: [
        {
          stage: "PRODUCTION_COMPLETION",
          label: "생산 완료",
          implemented: true,
          records: completions.map((c) => ({
            id: c.id,
            productionOrderNo: c.poLine.order.orderNo,
            qty: c.qty,
            completedOn: c.completedOn.toISOString().slice(0, 10),
            lotNo: c.lotNo,
            enteredBy: c.enteredBy,
          })),
        },
        {
          stage: "MANUFACTURER_QA",
          label: "제조소 입고·검사 수신 (시장출하 판정과 분리)",
          implemented: true,
          records: qaRecords.map((q) => ({
            id: q.id,
            recordType: q.recordType,
            result: q.result,
            inspectedOn: q.inspectedOn.toISOString().slice(0, 10),
            documentName: q.documentName,
            recordedBy: q.recordedBy,
          })),
        },
        {
          stage: "LOT_EVIDENCE",
          label: "증빙 자료 (COA 등)",
          implemented: true,
          records: lot.evidences.map((ev) => ({
            id: ev.id,
            evidenceType: ev.evidenceType,
            fileName: ev.fileName,
            fileSha256: ev.fileSha256,
            uploadedBy: ev.uploadedBy,
            uploadedAt: ev.uploadedAt.toISOString(),
          })),
        },
        {
          stage: "MARKET_RELEASE_DECISION",
          label: "시장출하 판정 (불변 이력)",
          implemented: true,
          records: lot.decisions.map((d) => ({
            id: d.id,
            decision: d.decision,
            reason: d.reason,
            decidedBy: d.decidedBy,
            decidedByName: d.decidedByName,
            reauthenticated: d.reauthenticated,
            evidenceCount: d.evidenceCount,
            decidedAt: d.decidedAt.toISOString(),
          })),
        },
        {
          stage: "RELEASE_NOTICE",
          label: "출하 허가 LOT 목록 통보 (G-1)",
          implemented: true,
          records: matchingNotices.map((n) => ({
            id: n.id,
            noticeNo: n.noticeNo,
            fileName: n.fileName,
            generatedBy: n.generatedBy,
            generatedAt: n.generatedAt.toISOString(),
            sentAt: n.sentAt?.toISOString() ?? null,
          })),
        },
        {
          stage: "SHIPMENT_REPORT",
          label: "제조소 출하보고",
          implemented: true,
          records: lot.shipmentLines.map((sl) => ({
            id: sl.id,
            batchId: sl.batch.id,
            batchKind: sl.batch.batchKind,
            fileName: sl.batch.fileName,
            shipDate: sl.shipDate.toISOString().slice(0, 10),
            customerName: sl.customerName,
            qty: Number(sl.qty),
            exports: sl.exportLines.map((el) => ({
              exportLogId: el.exportLog.id,
              fileName: el.exportLog.fileName,
              exportedAt: el.exportLog.exportedAt.toISOString(),
              releaseDecisionId: el.releaseDecisionId,
              traceKey: el.traceKey,
            })),
          })),
        },
        {
          stage: "UNRELEASED_INCIDENT",
          label: "품질·무판정 출하 사건 (WP-08A · WP-09 통합)",
          implemented: true,
          records: lot.incidents.map((inc) => ({
            id: inc.id,
            incidentCode: inc.incidentCode,
            incidentType: inc.incidentType,
            status: inc.status,
            customerName: inc.customerName,
            qty: inc.qty !== null ? Number(inc.qty) : null,
            shipDate: inc.shipDate ? inc.shipDate.toISOString().slice(0, 10) : null,
            description: inc.description,
            resolutionNote: inc.resolutionNote,
            resolvedBy: inc.resolvedBy,
            resolvedAt: inc.resolvedAt?.toISOString() ?? null,
          })),
        },
        {
          stage: "RECALL",
          label: "모의회수 · 실제회수 실행 이력 (WP-09)",
          implemented: true,
          records: lot.recallRuns.map((rr) => ({
            id: rr.id,
            recallNo: rr.recallNo,
            recallType: rr.recallType,
            asOfAt: rr.asOfAt.toISOString(),
            elapsedMs: rr.elapsedMs,
            totalShippedQty: Number(rr.totalShippedQty),
            traceCompletenessPct: Number(rr.traceCompletenessPct),
            targetCount: rr.targets.length,
            executedBy: rr.executedBy,
          })),
        },
        // M-6: 미구현 단계 명시 (RECALL은 WP-09 구현 완료되어 제외)
        ...UNIMPLEMENTED_TRACE_STAGES.filter((u) => u.stage !== "RECALL").map((u) => ({
          stage: u.stage,
          label: u.label,
          implemented: false as const,
          reason: u.reason,
          records: [] as never[],
        })),
      ],
    });
  } catch (e) {
    return toM7Response(e);
  }
}
