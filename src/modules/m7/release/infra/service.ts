import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { kstDate } from "@/modules/m7/shared/time";
import {
  buildEcountTraceKey,
  hasLeadingZeroConflict,
  normalizeLotNo,
} from "../rules";

type DbClient = PrismaClient | Prisma.TransactionClient;

/**
 * P1-5: LOT 완료 누계는 저장하지 않고 ProductionCompletion(역분개 포함)에서 실시간 계산한다.
 */
export async function computeCompletedQtyByLotIds(
  db: DbClient,
  lotIds: string[]
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const uniqueIds = [...new Set(lotIds.filter(Boolean))];
  if (uniqueIds.length === 0) return result;

  const grouped = await db.productionCompletion.groupBy({
    by: ["lotId"],
    where: { lotId: { in: uniqueIds } },
    _sum: { qty: true },
  });
  for (const g of grouped) {
    if (g.lotId) {
      result.set(g.lotId, Number(g._sum.qty ?? 0));
    }
  }
  return result;
}

export async function upsertLotFromActivity(
  db: DbClient,
  params: {
    manufacturerCode: string;
    itemCode: string;
    rawLotNo: string;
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
    const updated =
      leadingZeroWarning && !existing.leadingZeroWarning
        ? await db.lot.update({
            where: { id: existing.id },
            data: { leadingZeroWarning: true },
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
      leadingZeroWarning,
      createdBy: params.actor,
    },
  });

  return {
    lot: created,
    leadingZeroConflictWith: conflictLot,
  };
}

/**
 * P1-3: 무판정 출하 판단 기준 = 출하일 이전에 해당 LOT가 포함된 유효한 출하허가 통보(RELEASE)가 발급됐는가.
 * - 출하일 이전(noticeDateKst < shipDateStr) 유효 통보 + 현재 PASS → 사건 없음
 * - 출하일 당일(noticeDateKst === shipDateStr) 유효 통보 → 사건을 열되 sameDayRelease: true ("당일 허가") 표시
 * - 통보 미발급·출하일 이후 발급·취소됨·미판정/HOLD/FAIL → 사건 생성 (sameDayRelease: false)
 */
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
  const shipDateStr = params.shipDate.toISOString().slice(0, 10);
  let releasedAt: Date | null = null;
  let sameDayRelease = false;

  if (params.lotId) {
    const [latestDecision, notices] = await Promise.all([
      db.releaseDecision.findFirst({
        where: { lotId: params.lotId },
        orderBy: [{ decidedAt: "desc" }, { id: "desc" }],
      }),
      db.releaseNotice.findMany({
        where: { manufacturerCode: params.manufacturerCode },
        orderBy: [{ generatedAt: "asc" }],
      }),
    ]);

    if (latestDecision?.decision === "PASS") {
      releasedAt = latestDecision.decidedAt;
    }

    // Collect revoked notice IDs up to shipDate
    const revokedNoticeIds = new Set<string>();
    for (const n of notices) {
      if (n.noticeKind === "REVOCATION" && Array.isArray(n.revokedNoticeIdsJson)) {
        for (const rid of n.revokedNoticeIdsJson as string[]) {
          revokedNoticeIds.add(rid);
        }
      }
    }

    const validReleaseNotices = notices.filter(
      (n) =>
        n.noticeKind === "RELEASE" &&
        !revokedNoticeIds.has(n.id) &&
        Array.isArray(n.lotIdsJson) &&
        (n.lotIdsJson as string[]).includes(params.lotId!)
    );

    if (latestDecision?.decision === "PASS" && validReleaseNotices.length > 0) {
      const earliestNotice = validReleaseNotices[0];
      const noticeDateStr = kstDate(earliestNotice.generatedAt);
      if (noticeDateStr < shipDateStr) {
        // Valid release notice issued strictly BEFORE shipDate -> no incident!
        return null;
      }
      if (noticeDateStr === shipDateStr) {
        // Same-day notice -> open incident tagged as "당일 허가" for fast resolution
        sameDayRelease = true;
      }
    }
  }

  const existing = await db.unreleasedShipmentIncident.findUnique({
    where: { shipmentLineId: params.shipmentLineId },
  });
  if (existing) return existing;

  const incidentCode = `INC-${shipDateStr.replace(/-/g, "")}-${createHash("sha256")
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
      sameDayRelease,
      status: "OPEN",
    },
  });
}

export interface ReleaseNoticeSnapshotRow {
  noticeNo: string;
  noticeKind: "RELEASE" | "REVOCATION";
  manufacturerCode: string;
  itemCode: string;
  normalizedLotNo: string;
  totalCompletedQty: number;
  decidedAt: string;
  decidedByName: string;
  reason: string;
  revokedNoticeNos?: string;
}

/**
 * P1-1: PASS였던 LOT가 HOLD/FAIL로 전환되면, 해당 LOT가 포함된 기존 출하허가 통보 목록과 함께
 * "출하 허가 취소 통보(REVOCATION)"를 자동 생성한다.
 */
export async function issueRevocationNoticeIfAffected(
  tx: Prisma.TransactionClient,
  params: {
    lot: { id: string; manufacturerCode: string; itemCode: string; normalizedLotNo: string };
    decision: { id: string; decision: string; reason: string; decidedByName: string; decidedAt: Date };
    actor: string;
  }
) {
  const releaseNotices = await tx.releaseNotice.findMany({
    where: {
      manufacturerCode: params.lot.manufacturerCode,
      noticeKind: "RELEASE",
    },
    orderBy: { generatedAt: "desc" },
  });

  const affectedNotices = releaseNotices.filter(
    (n) => Array.isArray(n.lotIdsJson) && (n.lotIdsJson as string[]).includes(params.lot.id)
  );
  if (affectedNotices.length === 0) {
    return { affectedNotices: [], revocationNotice: null };
  }

  const completedMap = await computeCompletedQtyByLotIds(tx, [params.lot.id]);
  const completedQty = completedMap.get(params.lot.id) ?? 0;

  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const suffix = createHash("sha256")
    .update(`REV:${params.lot.id}:${params.decision.id}:${Date.now()}`)
    .digest("hex")
    .slice(0, 6)
    .toUpperCase();
  const noticeNo = `REV-${dateTag}-${suffix}`;
  const fileName = `출하허가취소통보_${params.lot.manufacturerCode}_${noticeNo}.xlsx`;

  const snapshotRows: ReleaseNoticeSnapshotRow[] = [
    {
      noticeNo,
      noticeKind: "REVOCATION",
      manufacturerCode: params.lot.manufacturerCode,
      itemCode: params.lot.itemCode,
      normalizedLotNo: params.lot.normalizedLotNo,
      totalCompletedQty: completedQty,
      decidedAt: params.decision.decidedAt.toISOString(),
      decidedByName: params.decision.decidedByName,
      reason: `[${params.decision.decision} 취소] ${params.decision.reason}`,
      revokedNoticeNos: affectedNotices.map((n) => n.noticeNo).join(", "),
    },
  ];
  const fileSha256 = createHash("sha256")
    .update(JSON.stringify(snapshotRows))
    .digest("hex");

  const revocationNotice = await tx.releaseNotice.create({
    data: {
      noticeNo,
      noticeKind: "REVOCATION",
      manufacturerCode: params.lot.manufacturerCode,
      lotCount: 1,
      lotIdsJson: [params.lot.id],
      revokedNoticeIdsJson: affectedNotices.map((n) => n.id),
      snapshotRowsJson: snapshotRows as unknown as Prisma.InputJsonValue,
      fileName,
      fileSha256,
      generatedBy: params.actor,
      note: `대상 통보: ${affectedNotices.map((n) => n.noticeNo).join(", ")} / 사유: ${params.decision.reason}`,
    },
  });

  return {
    affectedNotices: affectedNotices.map((n) => ({
      id: n.id,
      noticeNo: n.noticeNo,
      fileName: n.fileName,
      generatedAt: n.generatedAt.toISOString(),
    })),
    revocationNotice: {
      id: revocationNotice.id,
      noticeNo: revocationNotice.noticeNo,
      noticeKind: revocationNotice.noticeKind,
      fileName: revocationNotice.fileName,
      generatedAt: revocationNotice.generatedAt.toISOString(),
      downloadUrl: `/api/m7/release-notices?downloadId=${revocationNotice.id}`,
    },
  };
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
    await tx.$queryRaw`
      SELECT id FROM "Lot" WHERE id = ANY(${sortedLotIds}::text[]) ORDER BY id FOR UPDATE
    `;
  }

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
          message: `${line.lineNo}행: 무판정 출하 사건(${line.unreleasedIncident.incidentCode}${line.unreleasedIncident.sameDayRelease ? " · 당일 허가" : ""})의 사후 처리 사유 기록이 필요합니다.`,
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
