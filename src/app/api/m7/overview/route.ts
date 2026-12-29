import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { PrismaOpenPurchasePort } from "@/modules/m7/planning-app/infra/open-purchases-prisma";
import { stockAsOf } from "@/modules/m7/planning-app";
import { mapWarehouseAsOf } from "@/modules/m7/planning-app/infra/prisma";
import { preferredM7Vendors } from "@/modules/m7/planning-app/infra/vendors";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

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
      pendingPostingCount,
      interruptedExportCount,
      issues,
      latestStock,
      vendors,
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
        select: { id: true, ecountCode: true, kind: true, name: true, spec: true, vendorId: true, unit: true, defaultUnitPrice: true },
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
          customerOrder: { select: { id: true, orderNo: true, customerName: true } },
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
        orderBy: [{ runAt: "desc" }, { id: "desc" }],
      }),
      openPort.listOpen(),
      prisma.consumptionPosting.findMany({
        orderBy: [{ postedOn: "desc" }, { id: "desc" }],
        take: 100,
      }),
      prisma.ecountExportBatch.findMany({
        omit: { fileBytes: true },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      prisma.consumptionPosting.count({ where: { status: "PENDING_EXPORT", exportBatchId: null } }),
      prisma.ecountExportBatch.count({ where: { fileSha256: { startsWith: "pending:" }, uploadedConfirmedAt: null } }),
      prisma.reconciliationIssue.findMany({
        orderBy: [{ status: "asc" }, { openedAt: "desc" }],
        take: 50,
      }),
      prisma.stockSnapshotImport.findFirst({
        where: { fileSha256: { not: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT" } },
        orderBy: [{ asOf: "desc" }, { id: "desc" }],
        include: { _count: { select: { rows: true } } },
      }),
      prisma.vendor.findMany({
        where: { isActive: true },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
    ]);

    const storedExportFiles = exportBatches.length ? await prisma.ecountExportBatch.findMany({
      where: { id: { in: exportBatches.map((batch) => batch.id) }, fileBytes: { not: null } },
      select: { id: true },
    }) : [];
    const downloadableExports = new Set(storedExportFiles.map((batch) => batch.id));

    // MRP 행별 원인 완제품(확정 스냅숏 기준)과 발주 전환 여부
    const mrpLines = latestMrpRun?.lines ?? [];
    const mrpMaterialCodes = [...new Set(mrpLines.map((l) => l.materialItemId))];
    const materialCodes = new Set(mrpMaterialCodes);
    const [reqLines, adoptions, preferredVendors, appliedBoms] = await Promise.all([
      mrpMaterialCodes.length && latestMrpRun
        ? prisma.requirementLine.findMany({
            where: {
              materialItemId: { in: mrpMaterialCodes },
              snapshot: {
                status: "ACTIVE",
                poLine: {
                  OR: [
                    { status: { in: ["CONFIRMED", "IN_PRODUCTION"] } },
                    {
                      status: "COMPLETED",
                      completions: { some: { enteredAt: { gt: latestMrpRun.runAt } } },
                    },
                  ],
                },
              },
            },
            select: {
              materialItemId: true,
              grossStockQty: true,
              snapshot: {
                select: {
                  poLine: {
                    select: {
                      finishedItemId: true,
                      orderQty: true,
                      completedQty: true,
                      status: true,
                      order: { select: { orderNo: true, manufacturerId: true } },
                    },
                  },
                },
              },
            },
          })
        : Promise.resolve([]),
      mrpLines.length
        ? prisma.suggestionAdoption.findMany({ where: { mrpRunLineId: { in: mrpLines.map((l) => l.id) } } })
        : Promise.resolve([]),
      preferredM7Vendors(prisma, allCatalogItems.filter((item) => item.ecountCode && materialCodes.has(item.ecountCode)), new Set(vendors.map((vendor) => vendor.id))),
      prisma.approvalRecord.findMany({
        where: { subjectType: "BOM_VERSION", subjectId: { in: bomVersions.map((version) => version.id) }, decision: "APPLIED" },
        select: { subjectId: true, decidedBy: true },
        orderBy: [{ decidedAt: "asc" }, { id: "asc" }],
      }),
    ]);
    const bomApplier = new Map(appliedBoms.map((record) => [record.subjectId, record.decidedBy]));
    const adoptedPoLines = adoptions.length
      ? await prisma.purchaseOrderLine.findMany({
          where: { id: { in: adoptions.map((a) => a.purchaseOrderLineId) } },
          select: { id: true, order: { select: { id: true, poNumber: true } } },
        })
      : [];
    const poByLineId = new Map(adoptedPoLines.map((l) => [l.id, l.order]));
    const adoptionByRunLine = new Map(
      adoptions.map((a) => [a.mrpRunLineId, poByLineId.get(a.purchaseOrderLineId) ?? null])
    );
    const sourcesByPair = new Map<
      string,
      { finishedItemCode: string; orderNo: string; orderQty: number; grossQty: string; poLineStatus: string }[]
    >();
    for (const r of reqLines) {
      const pl = r.snapshot.poLine;
      const k = `${r.materialItemId}\u0001${pl.order.manufacturerId}`;
      const arr = sourcesByPair.get(k) ?? [];
      arr.push({
        finishedItemCode: pl.finishedItemId,
        orderNo: pl.order.orderNo,
        orderQty: pl.orderQty,
        grossQty: String(r.grossStockQty),
        poLineStatus: pl.status,
      });
      sourcesByPair.set(k, arr);
    }

    const finishedItems = allCatalogItems.filter((it) => it.kind === "FINISHED");
    const materialCount = allCatalogItems.filter((it) => it.kind === "MATERIAL").length;
    const itemByCode = new Map(
      allCatalogItems.map((it) => [it.ecountCode!, it])
    );
    const vendorName = new Map(vendors.map((v) => [v.id, v.name]));

    return NextResponse.json({
      manufacturers,
      approverAssignment,
      catalogSummary: {
        finishedCount: finishedItems.length,
        materialCount,
      },
      finishedItems,
      vendors,
      latestStock: latestStock
        ? {
            id: latestStock.id,
            asOf: latestStock.asOf.toISOString(),
            rowCount: latestStock._count.rows,
            importedBy: latestStock.importedBy,
            warehouses: manufacturers.map((m) => ({
              name: m.name,
              asOf: stockAsOf(
                { id: latestStock.id, fileSha256: latestStock.fileSha256, takenAt: latestStock.asOf, rows: [], warehouseAsOf: mapWarehouseAsOf(latestStock) },
                m.ecountWarehouseCode
              ) ?? null,
            })),
          }
        : null,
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
          appliedBy: bomApplier.get(v.id) ?? null,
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
        customerOrder: po.customerOrder ?? null,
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
              reversalOfId: c.reversalOfId,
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
              const preferredVendorId = matInfo ? preferredVendors.get(matInfo.id) : undefined;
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
                sejongUsableQty: String(l.sejongUsableQty),
                transferSuggestedQty: String(l.transferSuggestedQty),
                suggestedQty: String(l.suggestedQty),
                excessQty: String(l.excessQty),
                excessPlanned: Number(l.excessQty) > 0,
                needDate: l.needDate ? l.needDate.toISOString().slice(0, 10) : null,
                orderByDate: l.orderByDate ? l.orderByDate.toISOString().slice(0, 10) : null,
                urgent: l.urgent,
                purchaseUnit: matInfo?.unit ?? null,
                defaultUnitPrice: matInfo?.defaultUnitPrice == null ? null : Number(matInfo.defaultUnitPrice),
                vendorId: preferredVendorId ?? null,
                vendorName: preferredVendorId ? vendorName.get(preferredVendorId) ?? null : null,
                adoptedPo: adoptionByRunLine.get(l.id) ?? null,
                sources: (sourcesByPair.get(`${l.materialItemId}\u0001${l.manufacturerId}`) ?? []).map((s) => ({
                  ...s,
                  finishedItemName: itemByCode.get(s.finishedItemCode)?.name ?? null,
                  finishedItemSpec: itemByCode.get(s.finishedItemCode)?.spec ?? null,
                })),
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
      pendingPostingCount,
      interruptedExportCount,
      exportBatches: exportBatches.map((b) => ({
        id: b.id,
        fileSha256: b.fileSha256,
        downloadAvailable: downloadableExports.has(b.id),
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
