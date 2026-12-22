import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import {
  buildEcountTraceKey,
  hasLeadingZeroConflict,
  normalizeLotNo,
} from "../rules";

type DbClient = PrismaClient | Prisma.TransactionClient;

export async function upsertLotFromActivity(
  db: DbClient,
  params: {
    manufacturerCode: string;
    itemCode: string;
    rawLotNo: string;
    addCompletedQty?: number;
    actor: string;
  }
) {
  const manufacturerCode = params.manufacturerCode.trim();
  const itemCode = params.itemCode.trim();
  const rawLotNo = params.rawLotNo.trim();
  const normalizedLotNo = normalizeLotNo(rawLotNo);

  const existingSameScope = await db.lot.findMany({
    where: { manufacturerCode, itemCode },
    select: { id: true, normalizedLotNo: true },
  });
  const conflictLot = hasLeadingZeroConflict(
    normalizedLotNo,
    existingSameScope.map((l) => l.normalizedLotNo)
  );
  const leadingZeroWarning = Boolean(conflictLot);

  const existing = await db.lot.findUnique({
    where: {
      manufacturerCode_itemCode_normalizedLotNo: {
        manufacturerCode,
        itemCode,
        normalizedLotNo,
      },
    },
  });

  if (existing) {
    const nextQty =
      params.addCompletedQty && params.addCompletedQty > 0
        ? Number(existing.totalCompletedQty) + params.addCompletedQty
        : Number(existing.totalCompletedQty);
    const updated =
      (params.addCompletedQty && params.addCompletedQty > 0) ||
      (leadingZeroWarning && !existing.leadingZeroWarning)
        ? await db.lot.update({
            where: { id: existing.id },
            data: {
              totalCompletedQty: String(nextQty),
              ...(leadingZeroWarning ? { leadingZeroWarning: true } : {}),
            },
          })
        : existing;
    return {
      lot: updated,
      leadingZeroConflictWith: conflictLot,
    };
  }

  const created = await db.lot.create({
    data: {
      manufacturerCode,
      itemCode,
      rawLotNo,
      normalizedLotNo,
      totalCompletedQty: String(
        params.addCompletedQty && params.addCompletedQty > 0
          ? params.addCompletedQty
          : 0
      ),
      leadingZeroWarning,
      createdBy: params.actor,
    },
  });

  return {
    lot: created,
    leadingZeroConflictWith: conflictLot,
  };
}

export async function recordIncidentIfUnreleased(
  db: DbClient,
  params: {
    shipmentLineId: string;
    lotId: string | null;
    lotNoRaw: string | null;
    manufacturerCode: string;
    itemCode: string;
    customerName: string;
    qty: number;
    shipDate: Date;
  }
) {
  let latestDecisionStatus: string | null = null;
  let releasedAt: Date | null = null;

  if (params.lotId) {
    const latest = await db.releaseDecision.findFirst({
      where: { lotId: params.lotId },
      orderBy: [{ decidedAt: "desc" }, { id: "desc" }],
    });
    latestDecisionStatus = latest?.decision ?? null;
    if (latest?.decision === "PASS") {
      releasedAt = latest.decidedAt;
    }
  }

  // Already PASS at the time of shipment report -> no incident
  if (latestDecisionStatus === "PASS") {
    return null;
  }

  const existing = await db.unreleasedShipmentIncident.findUnique({
    where: { shipmentLineId: params.shipmentLineId },
  });
  if (existing) return existing;

  const incidentCode = `INC-${params.shipDate.toISOString().slice(0, 10).replace(/-/g, "")}-${createHash("sha256")
    .update(params.shipmentLineId)
    .digest("hex")
    .slice(0, 6)
    .toUpperCase()}`;

  return db.unreleasedShipmentIncident.create({
    data: {
      incidentCode,
      shipmentLineId: params.shipmentLineId,
      lotId: params.lotId,
      lotNoRaw: params.lotNoRaw,
      manufacturerCode: params.manufacturerCode,
      itemCode: params.itemCode,
      customerName: params.customerName,
      qty: String(params.qty),
      shipDate: params.shipDate,
      releasedAt,
      status: "OPEN",
    },
  });
}

export interface GateBlockedLine {
  shipmentLineId: string;
  lineNo: number;
  itemCode: string | null;
  itemName: string;
  lotNo: string | null;
  lotId: string | null;
  reasonCode:
    | "UNMAPPED_ITEM"
    | "LOT_UNLINKED"
    | "NOT_RELEASED"
    | "LOT_HOLD"
    | "LOT_FAIL"
    | "UNRESOLVED_INCIDENT"
    | "ESCALATED_RECALL";
  message: string;
}

export interface GatePassedLine {
  shipmentLineId: string;
  lineNo: number;
  lotId: string;
  lotNo: string;
  releaseDecisionId: string;
  traceKey: string;
}

/**
 * Runs inside a transaction with row-level FOR UPDATE locks on all referenced Lots
 * so concurrent HOLD decision and Excel export are strictly serialized (AC-05).
 */
export async function evaluateShipmentBatchReleaseGate(
  tx: Prisma.TransactionClient,
  batchId: string
) {
  const batch = await tx.shipmentReportBatch.findUnique({
    where: { id: batchId },
    include: {
      lines: {
        orderBy: { lineNo: "asc" },
        include: {
          unreleasedIncident: true,
        },
      },
    },
  });
  if (!batch) {
    return null;
  }

  // Resolve missing lotIds on-the-fly for legacy/existing lines that have lotNo + ecountItemCode
  const lotIdsToLock = new Set<string>();
  const resolvedLotIdByLineId = new Map<string, string | null>();
  for (const line of batch.lines) {
    if (line.lotId) {
      lotIdsToLock.add(line.lotId);
      resolvedLotIdByLineId.set(line.id, line.lotId);
    } else if (line.lotNo && line.ecountItemCode) {
      const norm = normalizeLotNo(line.lotNo);
      const found = await tx.lot.findUnique({
        where: {
          manufacturerCode_itemCode_normalizedLotNo: {
            manufacturerCode: batch.manufacturerCode,
            itemCode: line.ecountItemCode,
            normalizedLotNo: norm,
          },
        },
        select: { id: true },
      });
      if (found) {
        lotIdsToLock.add(found.id);
        resolvedLotIdByLineId.set(line.id, found.id);
      } else {
        resolvedLotIdByLineId.set(line.id, null);
      }
    } else {
      resolvedLotIdByLineId.set(line.id, null);
    }
  }

  const sortedLotIds = [...lotIdsToLock].sort();
  if (sortedLotIds.length > 0) {
    // Acquire deterministic row-level lock on every Lot before reading latest decisions
    await tx.$queryRaw`
      SELECT id FROM "Lot" WHERE id = ANY(${sortedLotIds}::text[]) ORDER BY id FOR UPDATE
    `;
  }

  // Load productionOrderNos for trace keys
  const poIds = [...new Set(batch.lines.map((l) => l.productionOrderId).filter(Boolean) as string[])];
  const prodOrders = poIds.length
    ? await tx.productionOrder.findMany({
        where: { id: { in: poIds } },
        select: { id: true, orderNo: true },
      })
    : [];
  const poNoById = new Map(prodOrders.map((p) => [p.id, p.orderNo]));

  const lots = sortedLotIds.length
    ? await tx.lot.findMany({
        where: { id: { in: sortedLotIds } },
        include: {
          decisions: {
            orderBy: [{ decidedAt: "desc" }, { id: "desc" }],
            take: 1,
          },
        },
      })
    : [];
  const lotById = new Map(lots.map((l) => [l.id, l]));

  const passedLines: GatePassedLine[] = [];
  const blockedLines: GateBlockedLine[] = [];

  for (const line of batch.lines) {
    if (!line.matched || !line.ecountItemCode) {
      blockedLines.push({
        shipmentLineId: line.id,
        lineNo: line.lineNo,
        itemCode: line.ecountItemCode,
        itemName: line.rawItemName,
        lotNo: line.lotNo,
        lotId: null,
        reasonCode: "UNMAPPED_ITEM",
        message: `${line.lineNo}행: ECOUNT 품목코드 미매핑 (${line.rawItemName})`,
      });
      continue;
    }

    const lotId = resolvedLotIdByLineId.get(line.id) ?? null;
    const lot = lotId ? lotById.get(lotId) : undefined;
    if (!lot) {
      blockedLines.push({
        shipmentLineId: line.id,
        lineNo: line.lineNo,
        itemCode: line.ecountItemCode,
        itemName: line.rawItemName,
        lotNo: line.lotNo,
        lotId: null,
        reasonCode: "LOT_UNLINKED",
        message: `${line.lineNo}행: LOT가 연결되지 않았거나 미등록 LOT입니다 (${line.lotNo ?? "LOT 없음"}).`,
      });
      continue;
    }

    const latestDecision = lot.decisions[0];
    if (!latestDecision) {
      blockedLines.push({
        shipmentLineId: line.id,
        lineNo: line.lineNo,
        itemCode: line.ecountItemCode,
        itemName: line.rawItemName,
        lotNo: lot.normalizedLotNo,
        lotId: lot.id,
        reasonCode: "NOT_RELEASED",
        message: `${line.lineNo}행: LOT ${lot.normalizedLotNo}의 시장출하 판정이 등록되지 않았습니다.`,
      });
      continue;
    }

    if (latestDecision.decision === "HOLD") {
      blockedLines.push({
        shipmentLineId: line.id,
        lineNo: line.lineNo,
        itemCode: line.ecountItemCode,
        itemName: line.rawItemName,
        lotNo: lot.normalizedLotNo,
        lotId: lot.id,
        reasonCode: "LOT_HOLD",
        message: `${line.lineNo}행: LOT ${lot.normalizedLotNo}가 보류(HOLD) 상태입니다 (${latestDecision.reason}).`,
      });
      continue;
    }

    if (latestDecision.decision === "FAIL") {
      blockedLines.push({
        shipmentLineId: line.id,
        lineNo: line.lineNo,
        itemCode: line.ecountItemCode,
        itemName: line.rawItemName,
        lotNo: lot.normalizedLotNo,
        lotId: lot.id,
        reasonCode: "LOT_FAIL",
        message: `${line.lineNo}행: LOT ${lot.normalizedLotNo}가 불합격(FAIL) 상태입니다 (${latestDecision.reason}).`,
      });
      continue;
    }

    // G-2 / G-3: Check UnreleasedShipmentIncident status
    if (line.unreleasedIncident) {
      if (line.unreleasedIncident.status === "OPEN") {
        blockedLines.push({
          shipmentLineId: line.id,
          lineNo: line.lineNo,
          itemCode: line.ecountItemCode,
          itemName: line.rawItemName,
          lotNo: lot.normalizedLotNo,
          lotId: lot.id,
          reasonCode: "UNRESOLVED_INCIDENT",
          message: `${line.lineNo}행: 무판정 출하 사건(${line.unreleasedIncident.incidentCode})의 사후 처리 사유 기록이 필요합니다.`,
        });
        continue;
      }
      if (line.unreleasedIncident.status === "ESCALATED_RECALL") {
        blockedLines.push({
          shipmentLineId: line.id,
          lineNo: line.lineNo,
          itemCode: line.ecountItemCode,
          itemName: line.rawItemName,
          lotNo: lot.normalizedLotNo,
          lotId: lot.id,
          reasonCode: "ESCALATED_RECALL",
          message: `${line.lineNo}행: 회수 대상으로 이관된 사건(${line.unreleasedIncident.incidentCode})입니다.`,
        });
        continue;
      }
    }

    const poNo =
      (line.productionOrderId ? poNoById.get(line.productionOrderId) : null) ??
      line.orderNo ??
      "NO-PO";
    const traceKey = buildEcountTraceKey({
      productionOrderNo: poNo,
      lotNo: lot.normalizedLotNo,
      lineKey: line.sourceKey.slice(0, 12),
    });

    passedLines.push({
      shipmentLineId: line.id,
      lineNo: line.lineNo,
      lotId: lot.id,
      lotNo: lot.normalizedLotNo,
      releaseDecisionId: latestDecision.id,
      traceKey,
    });
  }

  return {
    batch,
    passedLines,
    blockedLines,
  };
}

export async function findAffectedExportsForLot(db: DbClient, lotId: string) {
  const exportLines = await db.shipmentExportLine.findMany({
    where: { lotId },
    orderBy: [{ createdAt: "desc" }],
    include: {
      exportLog: {
        select: {
          id: true,
          batchId: true,
          fileName: true,
          exportedBy: true,
          exportedAt: true,
        },
      },
      releaseDecision: {
        select: { id: true, decision: true, decidedAt: true },
      },
    },
  });

  return exportLines.map((el) => ({
    exportLogId: el.exportLog.id,
    batchId: el.exportLog.batchId,
    fileName: el.exportLog.fileName,
    exportedBy: el.exportLog.exportedBy,
    exportedAt: el.exportLog.exportedAt.toISOString(),
    shipmentLineId: el.shipmentLineId,
    releaseDecisionId: el.releaseDecisionId,
    decisionAtExport: el.releaseDecision.decision,
    traceKey: el.traceKey,
    qty: Number(el.qty),
  }));
}
