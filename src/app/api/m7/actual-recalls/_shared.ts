import { prisma } from "@/lib/prisma";
import {
  computeActualRecallSummary,
  computeRecallTargets,
  type EcountVendorContact,
  type RecallShipmentInput,
  type ReleaseDecisionSource,
} from "@/modules/m7/recall";

export function parseIsoDateStrict(value: string): Date | null {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

export async function loadLotRecallTargetsAsOf(lotId: string, asOfDateStr: string) {
  const asOfDateObj = parseIsoDateStrict(asOfDateStr);
  if (!asOfDateObj) return null;

  const lot = await prisma.lot.findUnique({
    where: { id: lotId },
    include: {
      decisions: { orderBy: [{ decidedAt: "desc" }, { id: "desc" }], take: 1 },
    },
  });
  if (!lot) return null;

  const [shipmentLines, vendors] = await Promise.all([
    prisma.shipmentLine.findMany({
      where: {
        shipDate: { lte: asOfDateObj },
        batch: { manufacturerCode: lot.manufacturerCode },
        OR: [
          { lotId: lot.id },
          { lotId: null, ecountItemCode: lot.itemCode, lotNo: { not: null } },
        ],
      },
      include: {
        exportLines: {
          orderBy: { createdAt: "desc" },
          take: 1,
          include: {
            exportLog: { select: { exportedAt: true } },
            releaseDecision: { select: { id: true, decision: true, decidedAt: true } },
          },
        },
      },
      orderBy: [{ shipDate: "asc" }, { id: "asc" }],
    }),
    prisma.vendor.findMany({
      where: { ecountVendorCode: { not: null } },
      select: {
        ecountVendorCode: true,
        name: true,
        contactPhone: true,
        contactEmail: true,
      },
    }),
  ]);

  const vendorsByEcountCode = new Map<string, EcountVendorContact>();
  for (const v of vendors) {
    const code = v.ecountVendorCode?.trim();
    if (!code) continue;
    vendorsByEcountCode.set(code, {
      ecountVendorCode: code,
      name: v.name,
      contactPhone: v.contactPhone,
      contactEmail: v.contactEmail,
    });
  }

  const latestLotDec = lot.decisions[0] ?? null;
  const inputs: RecallShipmentInput[] = shipmentLines.map((l) => {
    const exp = l.exportLines[0];
    let releaseDecisionSource: ReleaseDecisionSource = "NONE";
    let releaseDecisionId: string | null = null;
    let releaseDecisionStatus: string | null = null;
    let releaseDecisionDecidedAt: string | null = null;
    let exportedAt: string | null = null;

    if (exp?.releaseDecision) {
      releaseDecisionSource = "EXPORT_AT_SHIPMENT";
      releaseDecisionId = exp.releaseDecision.id;
      releaseDecisionStatus = exp.releaseDecision.decision;
      releaseDecisionDecidedAt = exp.releaseDecision.decidedAt.toISOString();
      exportedAt = exp.exportLog?.exportedAt.toISOString() ?? exp.createdAt.toISOString();
    } else if (l.lotId === lot.id && latestLotDec) {
      releaseDecisionSource = "CURRENT_LOT_DECISION";
      releaseDecisionId = latestLotDec.id;
      releaseDecisionStatus = latestLotDec.decision;
      releaseDecisionDecidedAt = latestLotDec.decidedAt.toISOString();
    }

    return {
      shipmentLineId: l.id,
      batchId: l.batchId,
      shipDate: l.shipDate.toISOString().slice(0, 10),
      lotId: l.lotId,
      lotNo: l.lotNo,
      customerCode: l.customerCode,
      customerName: l.customerName,
      shippedQty: Number(l.qty),
      unit: l.unit,
      releaseDecisionId,
      releaseDecisionStatus,
      releaseDecisionSource,
      releaseDecisionDecidedAt,
      exportedAt,
    };
  });

  const computed = computeRecallTargets({
    lotId: lot.id,
    normalizedLotNo: lot.normalizedLotNo,
    shipments: inputs,
    vendorsByEcountCode,
  });

  return { lot, computed };
}

export async function loadSerializedActualRecallCase(id: string) {
  const c = await prisma.actualRecallCase.findUnique({
    where: { id },
    include: {
      incident: { select: { id: true, incidentCode: true, incidentType: true, investigationStatus: true } },
      sourceMockRun: { select: { id: true, recallNo: true, asOfDate: true } },
      customers: { orderBy: [{ active: "desc" }, { createdAt: "asc" }] },
      events: { orderBy: [{ recordedAt: "asc" }, { id: "asc" }] },
      receipts: { orderBy: [{ receivedOn: "asc" }, { recordedAt: "asc" }] },
      scopeChanges: { orderBy: [{ changedAt: "asc" }, { id: "asc" }] },
    },
  });
  if (!c) return null;
  return serializeActualRecallCase(c);
}

export function serializeActualRecallCase(c: {
  id: string;
  recallNo: string;
  idempotencyKey: string | null;
  incidentId: string;
  sourceMockRunId: string | null;
  lotId: string;
  manufacturerCode: string;
  itemCode: string;
  normalizedLotNo: string;
  initiatedOn: string;
  scopeAsOfDate: string;
  initialScopeSnapshotJson: unknown;
  status: string;
  fullyRecovered: boolean;
  initiationReason: string;
  initiatedBy: string;
  initiatedAt: Date;
  closedBy: string | null;
  closedAt: Date | null;
  closureReason: string | null;
  unrecoveredDisposition: string | null;
  incident?: { id: string; incidentCode: string; incidentType: string; investigationStatus: string } | null;
  sourceMockRun?: { id: string; recallNo: string; asOfDate: string } | null;
  customers: Array<{
    id: string;
    customerCode: string | null;
    customerName: string;
    unit: string;
    shippedQty: unknown;
    sourceLinesJson: unknown;
    confirmedTargetQty: unknown;
    manualReturnRef: string | null;
    manualReturnQtyNote: string | null;
    contactable: boolean;
    contactStatus: string;
    contactSummary: string | null;
    progressStatus: string;
    unrecoveredReason: string | null;
    followUpNote: string | null;
    active: boolean;
  }>;
  events: Array<{
    id: string;
    customerTargetId: string | null;
    eventType: string;
    contactChannel: string | null;
    contactResult: string | null;
    confirmedQty: unknown;
    note: string;
    evidenceRef: string | null;
    recordedBy: string;
    recordedAt: Date;
  }>;
  receipts: Array<{
    id: string;
    customerTargetId: string | null;
    idempotencyKey: string;
    receivedOn: string;
    customerCode: string | null;
    customerName: string;
    itemCode: string;
    normalizedLotNo: string;
    qty: unknown;
    unit: string;
    warehouseName: string;
    sourceShipmentLineId: string | null;
    evidenceRef: string | null;
    isException: boolean;
    exceptionReason: string | null;
    correctionOfId: string | null;
    note: string | null;
    recordedBy: string;
    recordedAt: Date;
  }>;
  scopeChanges: Array<{
    id: string;
    changeType: string;
    reason: string;
    beforeSummaryJson: unknown;
    afterSummaryJson: unknown;
    addedSourceLinesJson: unknown;
    changedBy: string;
    changedAt: Date;
  }>;
}) {
  const summary = computeActualRecallSummary(
    c.customers.map((cu) => ({
      id: cu.id,
      customerCode: cu.customerCode,
      customerName: cu.customerName,
      unit: cu.unit,
      shippedQty: Number(cu.shippedQty),
      confirmedTargetQty: cu.confirmedTargetQty !== null ? Number(cu.confirmedTargetQty) : null,
      manualReturnRef: cu.manualReturnRef,
      manualReturnQtyNote: cu.manualReturnQtyNote,
      contactable: cu.contactable,
      contactStatus: cu.contactStatus,
      progressStatus: cu.progressStatus,
      active: cu.active,
    })),
    c.receipts.map((r) => ({
      id: r.id,
      customerTargetId: r.customerTargetId,
      qty: Number(r.qty),
      unit: r.unit,
      isException: r.isException,
      correctionOfId: r.correctionOfId,
    }))
  );

  const metricsByCustomerId = new Map(summary.customerMetrics.map((m) => [m.customerId, m]));

  return {
    id: c.id,
    recallNo: c.recallNo,
    idempotencyKey: c.idempotencyKey,
    incidentId: c.incidentId,
    incidentCode: c.incident?.incidentCode ?? null,
    incidentType: c.incident?.incidentType ?? null,
    sourceMockRunId: c.sourceMockRunId,
    sourceMockRecallNo: c.sourceMockRun?.recallNo ?? null,
    lotId: c.lotId,
    manufacturerCode: c.manufacturerCode,
    itemCode: c.itemCode,
    normalizedLotNo: c.normalizedLotNo,
    initiatedOn: c.initiatedOn,
    scopeAsOfDate: c.scopeAsOfDate,
    initialScopeSnapshot: c.initialScopeSnapshotJson,
    status: c.status,
    fullyRecovered: summary.fullyRecovered,
    closedFullyRecoveredFlag: c.fullyRecovered,
    initiationReason: c.initiationReason,
    initiatedBy: c.initiatedBy,
    initiatedAt: c.initiatedAt.toISOString(),
    closedBy: c.closedBy,
    closedAt: c.closedAt?.toISOString() ?? null,
    closureReason: c.closureReason,
    unrecoveredDisposition: c.unrecoveredDisposition,
    summary: {
      unitSummaries: summary.unitSummaries,
      activeCustomerCount: summary.activeCustomerCount,
      confirmedTargetCustomerCount: summary.confirmedTargetCustomerCount,
      unconfirmedTargetCustomerCount: summary.unconfirmedTargetCustomerCount,
      unregisteredContactCount: summary.unregisteredContactCount,
      exceptionReceiptCount: summary.exceptionReceiptCount,
      fullyRecovered: summary.fullyRecovered,
    },
    customers: c.customers.map((cu) => {
      const m = metricsByCustomerId.get(cu.id);
      return {
        id: cu.id,
        customerCode: cu.customerCode,
        customerName: cu.customerName,
        unit: cu.unit,
        shippedQty: Number(cu.shippedQty),
        sourceLines: Array.isArray(cu.sourceLinesJson) ? cu.sourceLinesJson : [],
        confirmedTargetQty: cu.confirmedTargetQty !== null ? Number(cu.confirmedTargetQty) : null,
        targetQtyConfirmed: m?.targetQtyConfirmed ?? false,
        effectiveRecoveredQty: m?.effectiveRecoveredQty ?? 0,
        exceptionReceiptQty: m?.exceptionReceiptQty ?? 0,
        unrecoveredQty: m?.unrecoveredQty ?? null,
        overRecoveredQty: m?.overRecoveredQty ?? 0,
        exceptionReceiptCount: m?.exceptionReceiptCount ?? 0,
        manualReturnRef: cu.manualReturnRef,
        manualReturnQtyNote: cu.manualReturnQtyNote,
        contactable: cu.contactable,
        contactStatus: cu.contactStatus,
        contactSummary: cu.contactSummary,
        progressStatus: cu.progressStatus,
        unrecoveredReason: cu.unrecoveredReason,
        followUpNote: cu.followUpNote,
        active: cu.active,
      };
    }),
    events: c.events.map((e) => ({
      id: e.id,
      customerTargetId: e.customerTargetId,
      eventType: e.eventType,
      contactChannel: e.contactChannel,
      contactResult: e.contactResult,
      confirmedQty: e.confirmedQty !== null ? Number(e.confirmedQty) : null,
      note: e.note,
      evidenceRef: e.evidenceRef,
      recordedBy: e.recordedBy,
      recordedAt: e.recordedAt.toISOString(),
    })),
    receipts: c.receipts.map((r) => ({
      id: r.id,
      customerTargetId: r.customerTargetId,
      idempotencyKey: r.idempotencyKey,
      receivedOn: r.receivedOn,
      customerCode: r.customerCode,
      customerName: r.customerName,
      itemCode: r.itemCode,
      normalizedLotNo: r.normalizedLotNo,
      qty: Number(r.qty),
      unit: r.unit,
      warehouseName: r.warehouseName,
      sourceShipmentLineId: r.sourceShipmentLineId,
      evidenceRef: r.evidenceRef,
      isException: r.isException,
      exceptionReason: r.exceptionReason,
      correctionOfId: r.correctionOfId,
      note: r.note,
      recordedBy: r.recordedBy,
      recordedAt: r.recordedAt.toISOString(),
    })),
    scopeChanges: c.scopeChanges.map((sc) => ({
      id: sc.id,
      changeType: sc.changeType,
      reason: sc.reason,
      beforeSummary: sc.beforeSummaryJson,
      afterSummary: sc.afterSummaryJson,
      addedSourceLines: sc.addedSourceLinesJson,
      changedBy: sc.changedBy,
      changedAt: sc.changedAt.toISOString(),
    })),
  };
}
