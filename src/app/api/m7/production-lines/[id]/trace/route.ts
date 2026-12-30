import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { readLatestStock } from "@/modules/m7/planning-app/infra/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  calculateOrderLineForecast,
  summarizeMaterialPoSettlement,
} from "@/modules/m7/release";

/**
 * Q07 (TRACE-01 · TRACE-02):
 * 생산발주 한 행(ProductionOrderLine)을 기준으로 고객 주문 → 원본 문서·변경 이력 → BOM·소요량 스냅숏
 * → 부자재 발주·실입고·창고이동 → 생산실적·LOT·검사·출하 허가·출하 → 정산·지급 상태를 한 번에 역추적한다.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await ctx.params;
    const url = new URL(req.url);
    const attributedQuery = url.searchParams.get("attributedReceiptQty");
    const unattributedQuery = url.searchParams.get("unattributedReceiptQty");
    const directShippedQuery = url.searchParams.get("directShippedQty");

    const poLine = await prisma.productionOrderLine.findUnique({
      where: { id },
      include: {
        order: true,
        snapshots: {
          orderBy: { fixedAt: "desc" },
          include: {
            lines: { orderBy: { bomLineNo: "asc" } },
          },
        },
        completions: {
          orderBy: { seq: "asc" },
          include: {
            lot: {
              include: {
                evidences: { orderBy: { uploadedAt: "asc" } },
                decisions: { orderBy: { decidedAt: "asc" } },
                shipmentLines: {
                  include: { batch: true },
                  orderBy: { id: "asc" },
                },
              },
            },
            postings: true,
          },
        },
      },
    });

    if (!poLine) {
      return NextResponse.json(
        { code: "NOT_FOUND", message: "생산발주 라인을 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const [manufacturer, finishedItem, customerOrders, latestStock] = await Promise.all([
      prisma.manufacturer.findUnique({ where: { id: poLine.order.manufacturerId } }),
      prisma.item.findFirst({ where: { ecountCode: poLine.finishedItemId } }),
      prisma.customerOrder.findMany({
        where: { productionOrderId: poLine.orderId },
        include: {
          lines: { orderBy: { lineNo: "asc" } },
          editLogs: { orderBy: { editedAt: "asc" } },
          document: {
            select: { id: true, fileName: true, sha256: true, mimeType: true, sizeBytes: true },
          },
          queueItems: {
            select: {
              id: true,
              sourceType: true,
              sourceRef: true,
              status: true,
              resolutionAction: true,
              resolutionReason: true,
              resolvedBy: true,
              resolvedAt: true,
            },
            orderBy: { receivedAt: "asc" },
          },
        },
      }),
      readLatestStock(prisma),
    ]);

    // 고객 주문 귀속량 계산: 동일 완제품 품번으로 연결된 주문행만 귀속, 합산 발주에서 미연결 수량은 UNVERIFIED로 분리
    const matchedCustomerLines = customerOrders.flatMap((co) =>
      co.lines
        .filter((cl) => cl.finishedItemCode === poLine.finishedItemId)
        .map((cl) => ({
          customerOrderId: co.id,
          orderNo: co.orderNo,
          customerName: co.customerName,
          dueDate: co.dueDate.toISOString().slice(0, 10),
          status: co.status,
          lineNo: cl.lineNo,
          rawName: cl.rawName,
          attributedEaQty: cl.eaQty ?? 0,
          document: co.document
            ? {
                id: co.document.id,
                fileName: co.document.fileName,
                sha256: co.document.sha256,
                downloadUrl: `/api/m7/intake-documents/${co.document.id}/download`,
              }
            : null,
          editLogs: co.editLogs.map((el) => ({
            id: el.id,
            lineNo: el.lineNo,
            field: el.field,
            beforeValue: el.beforeValue,
            afterValue: el.afterValue,
            reason: el.reason,
            editedBy: el.editedBy,
            editedAt: el.editedAt.toISOString(),
          })),
          intakeHistory: co.queueItems,
        }))
    );

    const totalAttributedOrderQty = matchedCustomerLines.reduce(
      (s, l) => s + l.attributedEaQty,
      0
    );
    const unlinkedOrderQty = Math.max(0, poLine.orderQty - totalAttributedOrderQty);

    const activeSnapshot =
      poLine.snapshots.find((s) => s.status === "ACTIVE") ?? poLine.snapshots[0] ?? null;
    const materialCodes = activeSnapshot
      ? [...new Set(activeSnapshot.lines.map((l) => l.materialItemId))]
      : [];

    const materialItems = materialCodes.length
      ? await prisma.item.findMany({
          where: { ecountCode: { in: materialCodes } },
          select: { id: true, ecountCode: true, name: true, unit: true },
        })
      : [];
    const itemById = new Map(materialItems.map((i) => [i.id, i]));
    const itemIds = materialItems.map((i) => i.id);

    // 해당 제조소·소요 자재와 연결된 사급 부자재 발주행, 입고, 창고이동, 배분·정산 조회 (동일 품목 타 제조소 오결합 방지)
    const [materialPoLines, transfers, qualityRecords] = await Promise.all([
      itemIds.length > 0
        ? prisma.purchaseOrderLine.findMany({
            where: {
              itemId: { in: itemIds },
              isConsigned: true,
              OR: [
                { manufacturerId: poLine.order.manufacturerId },
                ...(manufacturer
                  ? [{ deliveryLocation: { contains: manufacturer.name } }]
                  : []),
              ],
            },
            include: {
              order: { include: { vendor: true } },
              receipts: { orderBy: { createdAt: "asc" } },
              allocations: {
                include: {
                  statementLine: true,
                },
                orderBy: { createdAt: "asc" },
              },
            },
            orderBy: { createdAt: "asc" },
          })
        : Promise.resolve([]),
      materialCodes.length > 0
        ? prisma.warehouseTransfer.findMany({
            where: {
              manufacturerId: poLine.order.manufacturerId,
              materialItemCode: { in: materialCodes },
            },
            orderBy: { createdAt: "asc" },
          })
        : Promise.resolve([]),
      prisma.qualityInspectionRecord.findMany({
        where: {
          OR: [
            { productionOrderNo: poLine.order.orderNo },
            ...(poLine.completions
              .map((c) => c.lot?.rawLotNo)
              .filter((x): x is string => Boolean(x)).length > 0
              ? [
                  {
                    itemCode: poLine.finishedItemId,
                    lotNo: {
                      in: poLine.completions
                        .map((c) => c.lot?.rawLotNo)
                        .filter((x): x is string => Boolean(x)),
                    },
                  },
                ]
              : []),
          ],
        },
        orderBy: { recordedAt: "asc" },
      }),
    ]);

    const allocMonths = [
      ...new Set(materialPoLines.flatMap((pl) => pl.allocations.map((a) => a.yearMonth))),
    ];
    const [closingPeriods, verifiedBillingReqs] = await Promise.all([
      allocMonths.length > 0
        ? prisma.closingPeriod.findMany({
            where: { yearMonth: { in: allocMonths } },
            select: { yearMonth: true, status: true, confirmedBy: true, confirmedAt: true },
          })
        : Promise.resolve([]),
      allocMonths.length > 0
        ? prisma.billingRequest.findMany({
            where: { yearMonth: { in: allocMonths }, status: "INVOICE_VERIFIED" },
            select: { yearMonth: true, vendorId: true },
          })
        : Promise.resolve([]),
    ]);

    const closedMonths = new Set(
      closingPeriods
        .filter((p) => p.status === "CLOSED" || p.status === "APPROVED")
        .map((p) => p.yearMonth)
    );
    const verifiedVendorMonth = new Set(
      verifiedBillingReqs.map((r) => `${r.yearMonth}:${r.vendorId}`)
    );

    const materialProcurementAndSettlement = materialPoLines.map((pl) => {
      const matMeta = pl.itemId ? itemById.get(pl.itemId) : null;
      const confirmedReceipts = pl.receipts.filter((r) => r.status === "CONFIRMED");
      const receivedNetQty = confirmedReceipts.reduce(
        (sum, r) =>
          sum + (r.type === "RETURN" ? -Number(r.quantity) : Number(r.quantity)),
        0
      );

      const settlement = summarizeMaterialPoSettlement({
        poLineId: pl.id,
        orderedQty: Number(pl.orderQty),
        receivedNetQty,
        allocations: pl.allocations.map((a) => ({
          allocationId: a.id,
          poLineId: pl.id,
          yearMonth: a.yearMonth,
          status: a.status,
          poUnitQty: Number(a.poUnitQty),
          allocatedSupplyAmount: a.allocatedSupplyAmount,
          periodClosed: closedMonths.has(a.yearMonth),
          invoiceVerified: verifiedVendorMonth.has(`${a.yearMonth}:${pl.order.vendorId}`),
        })),
      });

      return {
        poLineId: pl.id,
        poNumber: pl.order.poNumber,
        lineCode: pl.lineCode,
        vendorName: pl.order.vendor.name,
        materialItemCode: matMeta?.ecountCode ?? null,
        itemName: pl.itemName,
        unit: pl.unit,
        orderedQty: Number(pl.orderQty),
        receivedNetQty: Number(receivedNetQty.toFixed(3)),
        receipts: pl.receipts.map((r) => ({
          id: r.id,
          receiptCode: r.receiptCode,
          arrivedDate: r.arrivedDate,
          receiptDate: r.receiptDate,
          registeredAt: r.createdAt.toISOString(),
          registeredBy: r.registeredBy,
          type: r.type,
          status: r.status,
          qty: Number(r.quantity),
        })),
        settlement: {
          state: settlement.settlementState,
          settledQty: settlement.settledQty,
          settledSupplyAmount: settlement.settledSupplyAmount.toString(),
          pendingProposalCount: settlement.pendingProposalCount,
        },
      };
    });

    // 완제품 창고 실재고 합계 (세종·제조소 스냅숏 중 해당 완제품 품번 실재고)
    const warehouseOnHandQty = (latestStock?.rows ?? [])
      .filter((r) => r.itemCode === poLine.finishedItemId && r.usable !== false)
      .reduce((sum, r) => sum + Number(r.qty.toString()), 0);

    // 완제품 창고이동 내역 (생산완료량에서 재차감하지 않음)
    const finishedTransfers = await prisma.warehouseTransfer.findMany({
      where: { materialItemCode: poLine.finishedItemId },
      orderBy: { createdAt: "asc" },
    });
    const subsequentTransferQty = finishedTransfers.reduce(
      (s, t) => s + Number(t.qty.toString()),
      0
    );

    const directShippedDefault = poLine.completions.reduce(
      (sum, c) =>
        sum +
        (c.lot?.shipmentLines.reduce((ls, sl) => ls + Number(sl.qty.toString()), 0) ?? 0),
      0
    );

    const attributedWarehouseReceiptQty =
      attributedQuery !== null ? Number(attributedQuery) : poLine.completedQty;
    const unattributedWarehouseReceiptQty =
      unattributedQuery !== null ? Number(unattributedQuery) : 0;
    const directShippedQty =
      directShippedQuery !== null ? Number(directShippedQuery) : directShippedDefault;

    const forecast = calculateOrderLineForecast({
      orderedQty: poLine.orderQty,
      completedQty: poLine.completedQty,
      warehouseOnHandQty,
      attributedWarehouseReceiptQty,
      unattributedWarehouseReceiptQty,
      directShippedQty,
      subsequentTransferQty,
    });

    return NextResponse.json({
      productionLine: {
        id: poLine.id,
        orderId: poLine.orderId,
        orderNo: poLine.order.orderNo,
        lineNo: poLine.lineNo,
        manufacturerCode: manufacturer?.code ?? null,
        manufacturerName: manufacturer?.name ?? null,
        warehouseCode: manufacturer?.ecountWarehouseCode ?? null,
        finishedItemCode: poLine.finishedItemId,
        finishedItemName: finishedItem?.name ?? poLine.finishedItemId,
        orderQty: poLine.orderQty,
        completedQty: poLine.completedQty,
        dueDate: poLine.dueDate.toISOString().slice(0, 10),
        status: poLine.status,
        confirmedBy: poLine.confirmedBy,
        confirmedAt: poLine.confirmedAt?.toISOString() ?? null,
      },
      customerOrders: {
        attributedLines: matchedCustomerLines,
        totalAttributedOrderQty,
        unlinkedOrderQty,
        attributionStatus:
          matchedCustomerLines.length === 0
            ? "UNVERIFIED"
            : unlinkedOrderQty > 0
              ? "PARTIAL_ATTRIBUTED"
              : "FULLY_ATTRIBUTED",
      },
      bomAndRequirements: {
        activeSnapshotId: activeSnapshot?.id ?? null,
        bomVersionId: activeSnapshot?.bomVersionId ?? null,
        fixedBy: activeSnapshot?.fixedBy ?? null,
        fixedAt: activeSnapshot?.fixedAt.toISOString() ?? null,
        snapshotHistoryCount: poLine.snapshots.length,
        lines: (activeSnapshot?.lines ?? []).map((rl) => ({
          bomLineNo: rl.bomLineNo,
          materialItemCode: rl.materialItemId,
          stage: rl.stage,
          procurementType: rl.procurementType,
          grossStockQty: rl.grossStockQty.toString(),
          stockUnit: rl.stockUnit,
        })),
      },
      materialProcurementAndSettlement,
      warehouseTransfers: transfers.map((t) => ({
        id: t.id,
        transferNo: t.transferNo,
        materialItemCode: t.materialItemCode,
        fromWarehouseCode: t.fromWarehouseCode,
        toWarehouseCode: t.toWarehouseCode,
        qty: t.qty.toString(),
        status: t.status,
        requestedDate: t.transferDate.toISOString().slice(0, 10),
      })),
      productionLotsAndShipments: {
        completions: poLine.completions.map((c) => ({
          id: c.id,
          seq: c.seq,
          qty: c.qty,
          cumulativeQty: c.cumulativeQty,
          completedOn: c.completedOn.toISOString().slice(0, 10),
          enteredBy: c.enteredBy,
          lot: c.lot
            ? {
                id: c.lot.id,
                lotNo: c.lot.rawLotNo,
                evidences: c.lot.evidences.map((ev) => ({
                  id: ev.id,
                  type: ev.evidenceType,
                  title: ev.fileName,
                  registeredBy: ev.uploadedBy,
                })),
                releaseDecisions: c.lot.decisions.map((d) => ({
                  id: d.id,
                  status: d.decision,
                  decidedBy: d.decidedByName || d.decidedBy,
                  decidedById: d.decidedBy,
                  decidedAt: d.decidedAt.toISOString(),
                })),
                shipments: c.lot.shipmentLines.map((sl) => ({
                  id: sl.id,
                  customerName: sl.customerName,
                  qty: sl.qty.toString(),
                  unit: sl.unit,
                  shippedOn: sl.shipDate.toISOString().slice(0, 10),
                })),
              }
            : null,
        })),
        qualityInspections: qualityRecords.map((qr) => ({
          id: qr.id,
          recordType: qr.recordType,
          lotNo: qr.lotNo,
          result: qr.result,
          inspectedOn: qr.inspectedOn.toISOString().slice(0, 10),
          recordedBy: qr.recordedBy,
        })),
      },
      forecast,
    });
  } catch (e) {
    return toM7Response(e);
  }
}
