import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { PrismaOpenPurchasePort } from "@/modules/m7/planning-app/infra/open-purchases-prisma";
import { toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function GET() {
  try {
    const now = new Date();
    const openPort = new PrismaOpenPurchasePort();

    const [
      manufacturers,
      approverAssignment,
      allCatalogItems,
      bomVersions,
      uploadBatches,
      productionOrders,
      latestMrpRun,
      openPurchases,
      postings,
      exportBatches,
      issues,
    ] = await Promise.all([
      prisma.manufacturer.findMany({
        where: { active: true },
        include: {
          ruleSets: {
            where: { status: "EFFECTIVE" },
            include: { _count: { select: { rules: true } } },
            take: 1,
          },
        },
        orderBy: { code: "asc" },
      }),
      prisma.approverAssignment.findFirst({
        where: {
          scope: "M7",
          validFrom: { lte: now },
          OR: [{ validTo: null }, { validTo: { gt: now } }],
        },
        orderBy: { validFrom: "desc" },
      }),
      prisma.item.findMany({
        where: { isActive: true, ecountCode: { not: null } },
        select: { id: true, ecountCode: true, kind: true, name: true, spec: true },
        orderBy: { ecountCode: "asc" },
      }),
      prisma.bomVersion.findMany({
        include: {
          lines: { orderBy: { lineNo: "asc" } },
          _count: { select: { lines: true } },
        },
        orderBy: [{ createdAt: "desc" }, { versionNo: "desc" }],
        take: 500,
      }),
      prisma.bomUploadBatch.findMany({
        include: {
          _count: { select: { issues: true, versions: true, rows: true } },
        },
        orderBy: { uploadedAt: "desc" },
        take: 20,
      }),
      prisma.productionOrder.findMany({
        include: {
          manufacturer: { select: { id: true, code: true, name: true, ecountWarehouseCode: true } },
          lines: {
            include: {
              snapshots: {
                where: { status: "ACTIVE" },
                include: { _count: { select: { lines: true } } },
                take: 1,
              },
              completions: { orderBy: { seq: "asc" } },
            },
            orderBy: { lineNo: "asc" },
          },
        },
        orderBy: { orderedOn: "desc" },
        take: 50,
      }),
      prisma.mrpRun.findFirst({
        include: {
          lines: { orderBy: [{ urgent: "desc" }, { materialItemId: "asc" }] },
        },
        orderBy: { runAt: "desc" },
      }),
      openPort.listOpen(),
      prisma.consumptionPosting.findMany({
        orderBy: [{ postedOn: "desc" }, { id: "desc" }],
        take: 100,
      }),
      prisma.ecountExportBatch.findMany({
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      prisma.reconciliationIssue.findMany({
        orderBy: [{ status: "asc" }, { openedAt: "desc" }],
        take: 50,
      }),
    ]);

    const finishedItems = allCatalogItems.filter((it) => it.kind === "FINISHED");
    const materialCount = allCatalogItems.filter((it) => it.kind === "MATERIAL").length;
    const itemByCode = new Map(
      allCatalogItems.map((it) => [it.ecountCode!, { name: it.name, spec: it.spec }])
    );

    return NextResponse.json({
      manufacturers,
      approverAssignment,
      catalogSummary: {
        finishedCount: finishedItems.length,
        materialCount,
      },
      finishedItems,
      bomVersions: bomVersions.map((v) => {
        const fgInfo = itemByCode.get(v.finishedItemId);
        return {
          id: v.id,
          finishedItemCode: v.finishedItemId,
          finishedItemName: fgInfo?.name ?? null,
          finishedItemSpec: fgInfo?.spec ?? null,
          versionNo: v.versionNo,
          status: v.status,
          baseQty: v.baseQty,
          effectiveFrom: v.effectiveFrom ? v.effectiveFrom.toISOString().slice(0, 10) : null,
          sourceDoc: v.sourceDoc,
          createdBy: v.createdBy,
          createdAt: v.createdAt.toISOString(),
          decidedAt: v.decidedAt?.toISOString() ?? null,
          effectiveAt: v.effectiveAt?.toISOString() ?? null,
          lineCount: v._count.lines,
          lines: v.lines.map((l) => {
            const matInfo = itemByCode.get(l.materialItemId);
            return {
              lineNo: l.lineNo,
              stage: l.stage,
              materialItemCode: l.materialItemId,
              materialItemName: matInfo?.name ?? null,
              materialItemSpec: matInfo?.spec ?? null,
              qtyPerBase: String(l.qtyPerBase),
              unit: l.unit,
              lossRatePct: String(l.lossRatePct),
            };
          }),
        };
      }),
      uploadBatches: uploadBatches.map((b) => ({
        id: b.id,
        fileName: b.fileName,
        status: b.status,
        uploadedBy: b.uploadedBy,
        uploadedAt: b.uploadedAt.toISOString(),
        rowCount: b._count.rows,
        issueCount: b._count.issues,
        versionCount: b._count.versions,
      })),
      productionOrders: productionOrders.map((po) => ({
        id: po.id,
        orderNo: po.orderNo,
        orderedOn: po.orderedOn.toISOString().slice(0, 10),
        createdBy: po.createdBy,
        manufacturer: po.manufacturer,
        lines: po.lines.map((l) => {
          const fgInfo = itemByCode.get(l.finishedItemId);
          return {
            id: l.id,
            lineNo: l.lineNo,
            finishedItemCode: l.finishedItemId,
            finishedItemName: fgInfo?.name ?? null,
            finishedItemSpec: fgInfo?.spec ?? null,
            orderQty: l.orderQty,
            completedQty: l.completedQty,
            dueDate: l.dueDate.toISOString().slice(0, 10),
            status: l.status,
            confirmedAt: l.confirmedAt?.toISOString() ?? null,
            confirmedBy: l.confirmedBy,
            activeSnapshotId: l.snapshots[0]?.id ?? null,
            activeSnapshotLineCount: l.snapshots[0]?._count.lines ?? 0,
            completions: l.completions.map((c) => ({
              id: c.id,
              seq: c.seq,
              qty: c.qty,
              cumulativeQty: c.cumulativeQty,
              completedOn: c.completedOn.toISOString().slice(0, 10),
              sourceKey: c.sourceKey,
              lotNo: c.lotNo,
              enteredBy: c.enteredBy,
            })),
          };
        }),
      })),
      latestMrpRun: latestMrpRun
        ? {
            id: latestMrpRun.id,
            runAt: latestMrpRun.runAt.toISOString(),
            runBy: latestMrpRun.runBy,
            inputHash: latestMrpRun.inputHash,
            resultHash: latestMrpRun.resultHash,
            lines: latestMrpRun.lines.map((l) => {
              const matInfo = itemByCode.get(l.materialItemId);
              return {
                id: l.id,
                materialItemCode: l.materialItemId,
                materialItemName: matInfo?.name ?? null,
                materialItemSpec: matInfo?.spec ?? null,
                manufacturerId: l.manufacturerId,
                grossOpen: String(l.grossOpen),
                projectedStock: String(l.projectedStock),
                openPurchase: String(l.openPurchase),
                netRequirement: String(l.netRequirement),
                suggestedQty: String(l.suggestedQty),
                needDate: l.needDate ? l.needDate.toISOString().slice(0, 10) : null,
                orderByDate: l.orderByDate ? l.orderByDate.toISOString().slice(0, 10) : null,
                urgent: l.urgent,
              };
            }),
          }
        : null,
      openPurchases: openPurchases.map((p) => ({
        materialItemCode: p.materialItemCode,
        manufacturerId: p.manufacturerId,
        openQty: p.openQty.toString(),
        expectedDate: p.expectedDate,
      })),
      postings: postings.map((p) => {
        const matInfo = itemByCode.get(p.materialItemId);
        return {
          id: p.id,
          completionId: p.completionId,
          materialItemCode: p.materialItemId,
          materialItemName: matInfo?.name ?? null,
          warehouseCode: p.warehouseCode,
          qty: String(p.qtyStockUnit),
          unit: p.unit,
          postingDate: p.postedOn.toISOString().slice(0, 10),
          status: p.status,
          exportBatchId: p.exportBatchId,
        };
      }),
      exportBatches: exportBatches.map((b) => ({
        id: b.id,
        fileSha256: b.fileSha256,
        rowCount: b.rowCount,
        createdBy: b.createdBy,
        createdAt: b.createdAt.toISOString(),
        confirmedAt: b.uploadedConfirmedAt?.toISOString() ?? null,
        confirmedBy: b.uploadedConfirmedBy,
      })),
      issues: issues.map((i) => {
        const matInfo = itemByCode.get(i.materialItemId);
        return {
          id: i.id,
          kind: i.kind,
          materialItemCode: i.materialItemId,
          materialItemName: matInfo?.name ?? null,
          warehouseCode: i.warehouseCode,
          expectedQty: i.expectedQty ? String(i.expectedQty) : null,
          actualQty: i.actualQty ? String(i.actualQty) : null,
          diffQty: i.diffQty ? String(i.diffQty) : null,
          status: i.status,
          openedAt: i.openedAt.toISOString(),
        };
      }),
    });
  } catch (e) {
    return toM7Response(e);
  }
}
