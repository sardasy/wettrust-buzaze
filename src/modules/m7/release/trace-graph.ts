/**
 * 03단계(T08): 단방향 정방향/역방향 LOT 계보 추적 순수 도메인 모듈.
 * - 한 번의 조회는 단일 방향(forward: IN→활동→OUT, backward: OUT→활동→IN)만 탐색하여
 *   공통 자재(예: 용기 CT-007)를 통해 무관한 타 배치가 역혼입되는 오류를 원천 차단한다.
 * - 방문 경로 추적으로 순환(cycle)을 차단하고, 동일 출하행(shipmentLineId)은 1회만 집계한다.
 * - Prisma/pg import 금지 (모듈 경계 준수).
 */

export type TraceDirection = "forward" | "backward";

export interface LotActivityLineInput {
  lotId: string;
  direction: "IN" | "OUT";
  qty: number;
  uom: string;
  stageId?: string | null;
}

export interface LotActivityInput {
  id: string;
  companyId: string;
  kind: string;
  occurredAt: string;
  reversed?: boolean;
  hasEvidence?: boolean;
  lines: LotActivityLineInput[];
}

export interface LotShipmentLinkInput {
  shipmentLineId: string;
  lotId: string;
  customerCode: string;
  customerName: string;
  qty: number;
  uom: string;
  shipDate: string;
}

export interface TraceEdge {
  activityId: string;
  fromLotId: string;
  toLotId: string;
  kind: string;
  occurredAt: string;
  unlinkedEvidence: boolean;
}

export interface DeduplicatedCustomerShipment {
  customerCode: string;
  customerName: string;
  uom: string;
  totalQty: number;
  shipmentLineIds: string[];
}

export interface LotLineageTraceResult {
  startLotId: string;
  direction: TraceDirection;
  reachedLotIds: string[];
  edges: TraceEdge[];
  shipments: LotShipmentLinkInput[];
  shipmentsByCustomer: DeduplicatedCustomerShipment[];
  cycleDetected: boolean;
  unlinkedEvidenceCount: number;
}

export function traceLotLineage(params: {
  startLotId: string;
  companyId: string;
  direction: TraceDirection;
  activities: LotActivityInput[];
  shipments?: LotShipmentLinkInput[];
}): LotLineageTraceResult {
  const { startLotId, companyId, direction, activities, shipments = [] } = params;

  // 회사 범위 및 유효(미취소) 활동만 필터링
  const validActivities = activities.filter(
    (a) => a.companyId === companyId && !a.reversed
  );

  // 단일 방향 인접 리스트 구축
  const adj = new Map<string, TraceEdge[]>();
  for (const act of validActivities) {
    const inLots = act.lines.filter((l) => l.direction === "IN" && l.qty > 0);
    const outLots = act.lines.filter((l) => l.direction === "OUT" && l.qty > 0);
    const unlinkedEvidence = act.hasEvidence === false;

    if (direction === "forward") {
      for (const inp of inLots) {
        for (const out of outLots) {
          const arr = adj.get(inp.lotId) ?? [];
          arr.push({
            activityId: act.id,
            fromLotId: inp.lotId,
            toLotId: out.lotId,
            kind: act.kind,
            occurredAt: act.occurredAt,
            unlinkedEvidence,
          });
          adj.set(inp.lotId, arr);
        }
      }
    } else {
      for (const out of outLots) {
        for (const inp of inLots) {
          const arr = adj.get(out.lotId) ?? [];
          arr.push({
            activityId: act.id,
            fromLotId: out.lotId,
            toLotId: inp.lotId,
            kind: act.kind,
            occurredAt: act.occurredAt,
            unlinkedEvidence,
          });
          adj.set(out.lotId, arr);
        }
      }
    }
  }

  const visitedLots = new Set<string>([startLotId]);
  const visitedEdges = new Set<string>();
  const edges: TraceEdge[] = [];
  let cycleDetected = false;

  const queue: string[] = [startLotId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const outgoing = adj.get(current) ?? [];
    for (const edge of outgoing) {
      const edgeKey = `${edge.activityId}\u0001${edge.fromLotId}\u0001${edge.toLotId}`;
      if (visitedEdges.has(edgeKey)) continue;
      visitedEdges.add(edgeKey);

      if (visitedLots.has(edge.toLotId)) {
        cycleDetected = true;
        continue;
      }

      edges.push(edge);
      visitedLots.add(edge.toLotId);
      queue.push(edge.toLotId);
    }
  }

  // 도달한 LOT들에 연결된 출하행을 shipmentLineId 기준으로 1회만 집계
  const seenShipmentLineIds = new Set<string>();
  const matchedShipments: LotShipmentLinkInput[] = [];
  for (const sh of shipments) {
    if (!visitedLots.has(sh.lotId)) continue;
    if (seenShipmentLineIds.has(sh.shipmentLineId)) continue;
    seenShipmentLineIds.add(sh.shipmentLineId);
    matchedShipments.push(sh);
  }

  // 고객·단위별 합산 (서로 다른 단위 합산 금지)
  const customerBuckets = new Map<string, DeduplicatedCustomerShipment>();
  for (const sh of matchedShipments) {
    const key = `${sh.customerCode}\u0001${sh.uom}`;
    const existing = customerBuckets.get(key);
    if (existing) {
      existing.totalQty += sh.qty;
      existing.shipmentLineIds.push(sh.shipmentLineId);
    } else {
      customerBuckets.set(key, {
        customerCode: sh.customerCode,
        customerName: sh.customerName,
        uom: sh.uom,
        totalQty: sh.qty,
        shipmentLineIds: [sh.shipmentLineId],
      });
    }
  }

  return {
    startLotId,
    direction,
    reachedLotIds: [...visitedLots],
    edges,
    shipments: matchedShipments,
    shipmentsByCustomer: [...customerBuckets.values()],
    cycleDetected,
    unlinkedEvidenceCount: edges.filter((e) => e.unlinkedEvidence).length,
  };
}
