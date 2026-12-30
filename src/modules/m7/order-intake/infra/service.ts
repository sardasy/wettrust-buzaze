import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { parsePoPdfBuffer } from "@/lib/po-pdf-parser";
import {
  buildCustomerKey,
  canTransitionQueueStatus,
  classifyParsedQueueStatus,
  compareParsedSnapshots,
  normalizeBusinessNo,
  normalizeOrderNo,
} from "../rules";
import { extractOrderNoCandidates } from "../order-change";
import type {
  OrderIntakeQueueStatus,
  OrderIntakeSourceType,
  ParsedOrderLineSnapshot,
  ParsedOrderSnapshot,
  SpfDkimStatus,
} from "../types";

export class OrderIntakeError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 400,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = "OrderIntakeError";
  }
}

export function parseIsoDateStrict(value: string): Date | null {
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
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

export async function storeIntakeDocument(input: {
  fileName: string;
  bytes: Uint8Array;
  mimeType?: string;
  uploadedBy: string;
}) {
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const existing = await prisma.orderIntakeDocument.findUnique({
    where: { sha256 },
    select: { id: true, fileName: true, sha256: true, sizeBytes: true, mimeType: true, createdAt: true },
  });
  if (existing) return existing;

  try {
    return await prisma.orderIntakeDocument.create({
      data: {
        fileName: input.fileName,
        mimeType: input.mimeType ?? "application/pdf",
        sizeBytes: input.bytes.byteLength,
        sha256,
        contentBytes: Buffer.from(input.bytes),
        uploadedBy: input.uploadedBy,
      },
      select: { id: true, fileName: true, sha256: true, sizeBytes: true, mimeType: true, createdAt: true },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const winner = await prisma.orderIntakeDocument.findUnique({
        where: { sha256 },
        select: { id: true, fileName: true, sha256: true, sizeBytes: true, mimeType: true, createdAt: true },
      });
      if (winner) return winner;
    }
    throw e;
  }
}

export function buildSnapshotFromOrder(order: {
  orderNo: string;
  customerName: string;
  businessNo: string | null;
  ecountCustomerCode: string | null;
  orderDate: Date | null;
  dueDate: Date;
  dueDateRaw: string | null;
  hasSplitDelivery: boolean;
  deliveryLocation: string | null;
  note: string | null;
  lines: Array<{
    lineNo: number;
    rawName: string;
    spec: string | null;
    pcsQty: number | null;
    eaQty: number | null;
    ctQty: number | null;
    needsQtyReview: boolean;
    qtyWarning: string | null;
    finishedItemCode: string | null;
    matched: boolean;
    matchReason: string | null;
  }>;
}): ParsedOrderSnapshot {
  return {
    orderNo: order.orderNo,
    customerName: order.customerName,
    businessNo: order.businessNo ?? "",
    ecountCustomerCode: order.ecountCustomerCode ?? undefined,
    orderDate: order.orderDate ? order.orderDate.toISOString().slice(0, 10) : "",
    dueDate: order.dueDate.toISOString().slice(0, 10),
    dueDateRaw: order.dueDateRaw ?? undefined,
    hasSplitDelivery: order.hasSplitDelivery,
    deliveryLocation: order.deliveryLocation ?? "",
    note: order.note ?? "",
    lines: order.lines.map((l) => ({
      lineNo: l.lineNo,
      rawName: l.rawName,
      spec: l.spec ?? "",
      pcs: l.pcsQty,
      ea: l.eaQty,
      ct: l.ctQty,
      needsQtyReview: l.needsQtyReview,
      qtyWarning: l.qtyWarning,
      finishedItemCode: l.finishedItemCode ?? "",
      matched: l.matched,
      matchReason: l.matchReason ?? "",
    })),
  };
}

/**
 * R-1 개정(ADR-003): 비교 기준은 마지막으로 적용한 발주서이고, 적용 이력이 없으면 최초 접수 원본이다.
 */
export async function loadBaselineSnapshot(
  client: Prisma.TransactionClient,
  order: Parameters<typeof buildSnapshotFromOrder>[0] & { id: string; parsedSnapshot: Prisma.JsonValue | null }
): Promise<{ snapshot: ParsedOrderSnapshot; appliedReceivedAt: Date | null }> {
  const applied = await client.orderIntakeQueueItem.findFirst({
    where: { linkedCustomerOrderId: order.id, resolutionAction: "APPLIED" },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    select: { parsedSnapshot: true, receivedAt: true },
  });
  const snapshot =
    (applied?.parsedSnapshot as ParsedOrderSnapshot | null | undefined) ??
    (order.parsedSnapshot as ParsedOrderSnapshot | null) ??
    buildSnapshotFromOrder(order);
  return { snapshot, appliedReceivedAt: applied?.receivedAt ?? null };
}

export async function enqueuePdfIntake(input: {
  fileName: string;
  bytes: Uint8Array;
  sourceType?: OrderIntakeSourceType;
  sourceRef?: string | null;
  senderAddress?: string | null;
  mailSubject?: string | null;
  spfDkimStatus?: SpfDkimStatus;
  actor: string;
}) {
  const doc = await storeIntakeDocument({
    fileName: input.fileName,
    bytes: input.bytes,
    uploadedBy: input.actor,
  });

  // AC-14: If this exact file (sha256) was previously EXCLUDED, do not re-surface it in the active queue
  const priorExcluded = await prisma.orderIntakeQueueItem.findFirst({
    where: { documentId: doc.id, status: "EXCLUDED" },
    orderBy: { resolvedAt: "desc" },
  });
  if (priorExcluded) {
    return {
      suppressedExcluded: true,
      document: doc,
      queueItem: priorExcluded,
      parsed: (priorExcluded.parsedSnapshot as ParsedOrderSnapshot | null) ?? null,
    };
  }

  const items = await prisma.item.findMany({
    where: { ecountCode: { not: null }, isActive: true, kind: "FINISHED" },
    select: { ecountCode: true, name: true, spec: true, kind: true },
  });
  const catalog = items.map((i) => ({
    ecountCode: i.ecountCode!,
    name: i.name,
    spec: i.spec,
    kind: i.kind,
  }));

  let parsed;
  try {
    parsed = await parsePoPdfBuffer(input.bytes, catalog);
  } catch {
    throw new OrderIntakeError(
      "INVALID_PDF",
      "PDF 문서를 해석할 수 없습니다. 손상되었거나 암호화된 PDF인지 확인하세요.",
      400
    );
  }

  const snapshot: ParsedOrderSnapshot = {
    orderNo: parsed.orderNo,
    customerName: parsed.customerName,
    businessNo: parsed.businessNo,
    orderDate: parsed.orderDate,
    dueDate: parsed.dueDate,
    dueDateRaw: parsed.dueDateRaw || undefined,
    hasSplitDelivery: parsed.hasSplitDelivery,
    hasMonthOnlyDue: parsed.hasMonthOnlyDue,
    partialParseBlocked: parsed.partialParseBlocked,
    ocrUsed: parsed.ocrUsed,
    deliveryLocation: parsed.deliveryLocation,
    note: parsed.note,
    lines: parsed.lines.map((l) => ({
      lineNo: l.lineNo,
      rawName: l.rawName,
      spec: l.spec,
      pcs: l.pcs,
      ea: l.ea,
      ct: l.ct,
      needsQtyReview: l.needsQtyReview,
      qtyWarning: l.qtyWarning,
      finishedItemCode: l.finishedItemCode,
      matched: l.matched,
      matchReason: l.matchReason,
    })),
  };

  const customerKey = buildCustomerKey({
    businessNo: parsed.businessNo,
    customerName: parsed.customerName,
  });
  const normalizedOrderNo = normalizeOrderNo(parsed.orderNo);
  const dueDateObj = parsed.dueDate ? parseIsoDateStrict(parsed.dueDate) : null;

  // Check existing CustomerOrder by (customerKey, normalizedOrderNo) or fileSha256
  const existingOrder =
    (customerKey !== "UNKNOWN" && normalizedOrderNo
      ? await prisma.customerOrder.findUnique({
          where: { customerKey_normalizedOrderNo: { customerKey, normalizedOrderNo } },
          include: { lines: { orderBy: { lineNo: "asc" } } },
        })
      : null) ??
    (await prisma.customerOrder.findUnique({
      where: { fileSha256: doc.sha256 },
      include: { lines: { orderBy: { lineNo: "asc" } } },
    }));

  let status: OrderIntakeQueueStatus;
  let linkedCustomerOrderId: string | null = null;
  let linkedProductionOrderId: string | null = null;
  let diffSummary: Prisma.InputJsonValue | undefined;
  let resolutionReason: string | null = null;
  let resolvedBy: string | null = null;
  let resolvedAt: Date | null = null;
  const warnings = [...parsed.warnings];

  if (existingOrder) {
    linkedCustomerOrderId = existingOrder.id;
    const confirmedSnap = buildSnapshotFromOrder(existingOrder);
    const { snapshot: originalSnap } = await loadBaselineSnapshot(prisma, existingOrder);
    const cmp = compareParsedSnapshots(snapshot, originalSnap, confirmedSnap);

    if (existingOrder.status === "CANCELLED") {
      // P-2 / AC-04: Reissue of cancelled order -> NEEDS_CHANGE_CONFIRM (do not auto-create new order)
      status = "NEEDS_CHANGE_CONFIRM";
      diffSummary = {
        kind: "REISSUE_AFTER_CANCEL",
        existingOrderStatus: existingOrder.status,
        originalDiffs: cmp.originalDiffs,
        confirmedDiffs: cmp.confirmedDiffs,
      } as unknown as Prisma.InputJsonValue;
      warnings.push("취소된 기존 주문과 동일한 주문번호가 재수신되었습니다. 변경·취소 확인 후 처리하세요.");
    } else if (cmp.relation === "IDENTICAL") {
      // R-1: Identical to original parsed snapshot -> DUPLICATE_LINKED (preserve source arrival record)
      status = "DUPLICATE_LINKED";
      diffSummary = {
        kind: "IDENTICAL_DUPLICATE",
        existingOrderStatus: existingOrder.status,
        originalDiffs: [],
        confirmedDiffs: cmp.confirmedDiffs,
      } as unknown as Prisma.InputJsonValue;
      resolutionReason = `기존 주문(${existingOrder.orderNo})과 원본 파싱값 일치 — 중복 연결`;
      resolvedBy = input.actor;
      resolvedAt = new Date();
    } else {
      // P-2 / R-1 / AC-04: Content changed (qty/dueDate/items) -> NEEDS_CHANGE_CONFIRM
      status = "NEEDS_CHANGE_CONFIRM";
      diffSummary = {
        kind: "ORDER_CHANGED",
        existingOrderStatus: existingOrder.status,
        originalDiffs: cmp.originalDiffs,
        confirmedDiffs: cmp.confirmedDiffs,
      } as unknown as Prisma.InputJsonValue;
      warnings.push(
        `기존 주문(${existingOrder.orderNo}) 대비 변경 ${cmp.originalDiffs.length}건 감지 — 확정 생산발주·BOM 스냅숏은 자동 수정되지 않습니다.`
      );
    }
  } else {
    // P-3 / AC-11: Check existing ProductionOrder by orderNo (even if registered without CustomerOrder)
    const existingPo = normalizedOrderNo
      ? await prisma.productionOrder.findFirst({
          where: { orderNo: { equals: parsed.orderNo.trim(), mode: "insensitive" } },
          select: { id: true, orderNo: true },
        })
      : null;

    if (existingPo) {
      status = "DUPLICATE_LINKED";
      linkedProductionOrderId = existingPo.id;
      diffSummary = {
        kind: "EXISTING_PRODUCTION_ORDER",
        productionOrderNo: existingPo.orderNo,
      } as unknown as Prisma.InputJsonValue;
      resolutionReason = `기존 생산발주(${existingPo.orderNo})와 주문번호 일치 — 자동 연결`;
      resolvedBy = input.actor;
      resolvedAt = new Date();
    } else {
      const classified = classifyParsedQueueStatus(snapshot, {
        spfDkimStatus: input.spfDkimStatus ?? "NOT_APPLICABLE",
      });
      status = classified.status;
      for (const r of classified.blockingReasons) {
        if (!warnings.includes(r)) warnings.push(r);
      }
    }
  }

  const queueItem = await prisma.orderIntakeQueueItem.create({
    data: {
      sourceType: input.sourceType ?? "DIRECT_UPLOAD",
      sourceRef: input.sourceRef ?? null,
      senderAddress: input.senderAddress ?? null,
      mailSubject: input.mailSubject ?? null,
      spfDkimStatus: input.spfDkimStatus ?? "NOT_APPLICABLE",
      documentId: doc.id,
      status,
      customerKey: customerKey !== "UNKNOWN" ? customerKey : null,
      customerName: parsed.customerName || null,
      businessNo: parsed.businessNo || null,
      orderNo: parsed.orderNo || null,
      normalizedOrderNo: normalizedOrderNo || null,
      dueDate: dueDateObj,
      dueDateRaw: parsed.dueDateRaw || null,
      deliveryLocation: parsed.deliveryLocation || null,
      note: parsed.note || null,
      hasSplitDelivery: parsed.hasSplitDelivery,
      hasMonthOnlyDue: parsed.hasMonthOnlyDue,
      partialParseBlocked: parsed.partialParseBlocked,
      parsedSnapshot: snapshot as unknown as Prisma.InputJsonValue,
      parseWarnings: warnings as unknown as Prisma.InputJsonValue,
      diffSummary,
      linkedCustomerOrderId,
      linkedProductionOrderId,
      resolutionReason,
      resolvedBy,
      resolvedAt,
      createdBy: input.actor,
    },
    include: {
      document: { select: { id: true, fileName: true, sha256: true, sizeBytes: true } },
      linkedCustomerOrder: { select: { id: true, orderNo: true, status: true, productionOrderId: true } },
      linkedProductionOrder: { select: { id: true, orderNo: true } },
    },
  });

  return {
    suppressedExcluded: false,
    document: doc,
    queueItem,
    parsed,
  };
}

/** 제목·본문의 주문번호가 기존 주문 1건과 정확히 일치할 때만 연결한다. 여러 건이면 담당자가 고른다. */
async function findOrderMentionedIn(source: string) {
  const candidates = extractOrderNoCandidates(source);
  if (candidates.length === 0) return null;
  const matches = await prisma.customerOrder.findMany({
    where: { normalizedOrderNo: { in: candidates } },
    select: { id: true, orderNo: true, status: true },
    take: 2,
  });
  return matches.length === 1 ? matches[0] : null;
}

export async function enqueueBodyReview(input: {
  sourceType?: "MAIL_BODY" | "BOARD_LINK";
  sourceRef?: string | null;
  senderAddress?: string | null;
  mailSubject: string;
  mailBody: string;
  spfDkimStatus?: SpfDkimStatus;
  customerName?: string | null;
  businessNo?: string | null;
  ecountCustomerCode?: string | null;
  orderNo?: string | null;
  actor: string;
}) {
  const customerKey = buildCustomerKey({
    businessNo: input.businessNo,
    ecountCustomerCode: input.ecountCustomerCode,
    customerName: input.customerName,
  });
  const normalizedOrderNo = normalizeOrderNo(input.orderNo);

  const existingOrder =
    customerKey !== "UNKNOWN" && normalizedOrderNo
      ? await prisma.customerOrder.findUnique({
          where: { customerKey_normalizedOrderNo: { customerKey, normalizedOrderNo } },
          select: { id: true, orderNo: true, status: true },
        })
      : normalizedOrderNo
        ? await prisma.customerOrder.findFirst({
            where: { normalizedOrderNo },
            orderBy: { receivedAt: "desc" },
            select: { id: true, orderNo: true, status: true },
          })
        : await findOrderMentionedIn(`${input.mailSubject}\n${input.mailBody}`);

  return prisma.orderIntakeQueueItem.create({
    data: {
      sourceType: input.sourceType ?? "MAIL_BODY",
      sourceRef: input.sourceRef ?? null,
      senderAddress: input.senderAddress ?? null,
      mailSubject: input.mailSubject.trim(),
      mailBody: input.mailBody.trim(),
      spfDkimStatus: input.spfDkimStatus ?? "NOT_APPLICABLE",
      status: "NEEDS_BODY_REVIEW",
      customerKey: customerKey !== "UNKNOWN" ? customerKey : null,
      customerName: input.customerName?.trim() || null,
      businessNo: input.businessNo?.trim() || null,
      ecountCustomerCode: input.ecountCustomerCode?.trim() || null,
      orderNo: input.orderNo?.trim() || null,
      normalizedOrderNo: normalizedOrderNo || null,
      linkedCustomerOrderId: existingOrder?.id ?? null,
      parseWarnings: ["첨부 PDF 없는 본문 요청(취소·변경 등)입니다. 내용을 확인 후 기존 주문과 대조·종결하세요."],
      createdBy: input.actor,
    },
    include: {
      linkedCustomerOrder: { select: { id: true, orderNo: true, status: true, productionOrderId: true } },
    },
  });
}

export interface AcceptQueueOverrides {
  orderNo?: string;
  customerName?: string;
  businessNo?: string | null;
  ecountCustomerCode?: string | null;
  ecountOrderNo?: string | null;
  orderDate?: string | null;
  dueDate?: string;
  deliveryLocation?: string | null;
  note?: string | null;
  confirmOriginalVerified?: boolean;
  confirmSplitDelivery?: boolean;
  lines?: Array<{
    lineNo: number;
    rawName: string;
    spec?: string | null;
    pcsQty?: number | null;
    eaQty?: number | null;
    ctQty?: number | null;
    needsQtyReview?: boolean;
    qtyWarning?: string | null;
    finishedItemCode?: string | null;
    matched?: boolean;
    matchReason?: string | null;
  }>;
}

export async function acceptQueueItem(input: {
  queueItemId: string;
  overrides?: AcceptQueueOverrides;
  actor: string;
}) {
  return prisma.$transaction(
    async (tx) => {
      // Q01: Serialize concurrent accept requests targeting the same queue item before reading its state.
      await tx.$queryRaw`SELECT id FROM "OrderIntakeQueueItem" WHERE id = ${input.queueItemId} FOR UPDATE`;
      const q = await tx.orderIntakeQueueItem.findUnique({
        where: { id: input.queueItemId },
        include: {
          document: { select: { id: true, fileName: true, sha256: true } },
        },
      });
    if (!q) {
      throw new OrderIntakeError("NOT_FOUND", "대기 큐 항목을 찾을 수 없습니다.", 404);
    }

    // R-3: Idempotent retry on already ACCEPTED or DUPLICATE_LINKED item -> 200 + existing order
    if ((q.status === "ACCEPTED" || q.status === "DUPLICATE_LINKED") && q.linkedCustomerOrderId) {
      const existingOrder = await tx.customerOrder.findUnique({
        where: { id: q.linkedCustomerOrderId },
        include: { lines: { orderBy: { lineNo: "asc" } } },
      });
      if (existingOrder) {
        return { reused: true, queueItem: q, order: existingOrder };
      }
    }

    if (q.status === "NEEDS_CHANGE_CONFIRM" || q.status === "NEEDS_BODY_REVIEW" || q.status === "NEEDS_PRODUCTION_ADJUST") {
      throw new OrderIntakeError(
        "CHANGE_CONFIRM_REQUIRED",
        "변경·취소 확인 또는 본문 확인 대상은 자동 주문 생성할 수 없습니다. 검토 후 적용, 주문 취소, 기각 중 하나로 처리하세요.",
        409
      );
    }

    if (!canTransitionQueueStatus(q.status as OrderIntakeQueueStatus, "ACCEPTED")) {
      throw new OrderIntakeError(
        "INVALID_QUEUE_TRANSITION",
        `현재 상태(${q.status})에서는 접수 확정할 수 없습니다.`,
        409
      );
    }

    const snap = (q.parsedSnapshot as ParsedOrderSnapshot | null) ?? null;
    const ov = input.overrides ?? {};

    // R-2 & P-5 server-side guards
    if (q.spfDkimStatus === "FAIL") {
      throw new OrderIntakeError(
        "SPF_DKIM_FAILED",
        "SPF/DKIM 검증 실패 메일은 바로 접수할 수 없습니다. 원본 발신자를 별도 확인하세요.",
        400
      );
    }
    if (q.partialParseBlocked && !ov.confirmOriginalVerified) {
      throw new OrderIntakeError(
        "PARTIAL_PARSE_BLOCKED",
        "표 일부만 읽혔을 수 있어 접수 차단되었습니다. 원본 PDF를 확인한 뒤 확인 체크 후 접수하세요.",
        400
      );
    }
    if (q.hasSplitDelivery && !ov.confirmSplitDelivery) {
      throw new OrderIntakeError(
        "SPLIT_DELIVERY_REVIEW_REQUIRED",
        `분할 납기("${q.dueDateRaw ?? ""}")가 감지되었습니다. 1차 범위에서는 원문 확인 및 납기 확정 체크 후에만 접수할 수 있습니다.`,
        400
      );
    }

    const orderNo = (ov.orderNo ?? q.orderNo ?? snap?.orderNo ?? "").trim();
    const customerName = (ov.customerName ?? q.customerName ?? snap?.customerName ?? "").trim();
    const businessNo = (ov.businessNo !== undefined ? ov.businessNo : (q.businessNo ?? snap?.businessNo ?? null))?.trim() || null;
    const ecountCustomerCode =
      (ov.ecountCustomerCode !== undefined ? ov.ecountCustomerCode : q.ecountCustomerCode)?.trim() || null;
    const ecountOrderNo = ov.ecountOrderNo?.trim() || null;
    const dueDateStr = (ov.dueDate ?? (q.dueDate ? q.dueDate.toISOString().slice(0, 10) : snap?.dueDate ?? "")).trim();
    const orderDateStr = (ov.orderDate !== undefined ? ov.orderDate : (snap?.orderDate ?? null))?.trim() || null;
    const deliveryLocation =
      (ov.deliveryLocation !== undefined ? ov.deliveryLocation : (q.deliveryLocation ?? snap?.deliveryLocation ?? null))?.trim() || null;
    const note = (ov.note !== undefined ? ov.note : (q.note ?? snap?.note ?? null))?.trim() || null;

    if (!orderNo || !customerName || !dueDateStr) {
      throw new OrderIntakeError(
        "INVALID_INPUT",
        "주문번호, 고객사명, 납기일은 필수입니다.",
        400
      );
    }
    const dueDate = parseIsoDateStrict(dueDateStr);
    if (!dueDate) {
      throw new OrderIntakeError("INVALID_DATE", "납기일 형식이 올바르지 않습니다(YYYY-MM-DD).", 400);
    }
    const orderDate = orderDateStr ? parseIsoDateStrict(orderDateStr) : null;
    if (orderDateStr && !orderDate) {
      throw new OrderIntakeError("INVALID_DATE", "발주일 형식이 올바르지 않습니다(YYYY-MM-DD).", 400);
    }

    const rawLines =
      ov.lines && ov.lines.length > 0
        ? ov.lines
        : (snap?.lines ?? []).map((l: ParsedOrderLineSnapshot) => ({
            lineNo: l.lineNo,
            rawName: l.rawName,
            spec: l.spec || null,
            pcsQty: l.pcs,
            eaQty: l.ea,
            ctQty: l.ct,
            needsQtyReview: l.needsQtyReview,
            qtyWarning: l.qtyWarning,
            finishedItemCode: l.finishedItemCode || null,
            matched: l.matched,
            matchReason: l.matchReason || null,
          }));

    if (rawLines.length === 0) {
      throw new OrderIntakeError("INVALID_INPUT", "최소 1개 이상의 주문 품목 행이 필요합니다.", 400);
    }

    const customerKey = buildCustomerKey({ businessNo, ecountCustomerCode, customerName });
    const normalizedOrderNo = normalizeOrderNo(orderNo);
    const fileSha256 = q.document?.sha256 ?? `queue:${q.id}`;
    const fileName = q.document?.fileName ?? null;

    // Check existing CustomerOrder by (customerKey, normalizedOrderNo) or fileSha256 before insert
    const existing =
      (await tx.customerOrder.findUnique({
        where: { customerKey_normalizedOrderNo: { customerKey, normalizedOrderNo } },
        include: { lines: { orderBy: { lineNo: "asc" } } },
      })) ??
      (await tx.customerOrder.findUnique({
        where: { fileSha256 },
        include: { lines: { orderBy: { lineNo: "asc" } } },
      }));

    if (existing) {
      // ADR-003: 같은 주문번호라도 내용이 다르면 중복으로 닫지 않고 변경 확인으로 돌린다.
      if (snap) {
        const { snapshot: baseline } = await loadBaselineSnapshot(tx, existing);
        const cmp = compareParsedSnapshots(snap, baseline, buildSnapshotFromOrder(existing));
        if (cmp.relation === "CHANGED") {
          const changedQ = await tx.orderIntakeQueueItem.update({
            where: { id: q.id },
            data: {
              status: "NEEDS_CHANGE_CONFIRM",
              linkedCustomerOrderId: existing.id,
              diffSummary: {
                kind: "ORDER_CHANGED",
                existingOrderStatus: existing.status,
                originalDiffs: cmp.originalDiffs,
                confirmedDiffs: cmp.confirmedDiffs,
              } as unknown as Prisma.InputJsonValue,
            },
          });
          return { reused: true, changeDetected: true, queueItem: changedQ, order: existing };
        }
      }
      const updatedQ = await tx.orderIntakeQueueItem.update({
        where: { id: q.id },
        data: {
          status: "DUPLICATE_LINKED",
          linkedCustomerOrderId: existing.id,
          resolutionReason: `기존 주문(${existing.orderNo})에 중복 연결`,
          resolvedBy: input.actor,
          resolvedAt: new Date(),
        },
      });
      return { reused: true, queueItem: updatedQ, order: existing };
    }

    // Q01: Another queue row may concurrently insert the same (customerKey, normalizedOrderNo) or fileSha256.
    // Use a SAVEPOINT so a P2002 unique-key conflict does not leave PostgreSQL in 25P02 aborted state.
    await tx.$executeRaw`SAVEPOINT before_order_insert`;
    try {
      const created = await tx.customerOrder.create({
        data: {
          orderNo,
          normalizedOrderNo,
          customerKey,
          customerName,
          businessNo,
          ecountCustomerCode,
          ecountOrderNo,
          orderDate,
          dueDate,
          dueDateRaw: q.dueDateRaw,
          hasSplitDelivery: q.hasSplitDelivery,
          deliveryLocation,
          note,
          fileName,
          fileSha256,
          documentId: q.documentId,
          parsedSnapshot: (q.parsedSnapshot as Prisma.InputJsonValue) ?? undefined,
          status: "RECEIVED",
          receivedBy: input.actor,
          lines: {
            create: rawLines.map((l, idx) => ({
              lineNo: l.lineNo ?? idx + 1,
              rawName: (l.rawName ?? "").trim() || `품목 ${idx + 1}`,
              spec: l.spec?.trim() || null,
              pcsQty: l.pcsQty ?? null,
              eaQty: l.eaQty ?? null,
              ctQty: l.ctQty ?? null,
              needsQtyReview: Boolean(l.needsQtyReview || l.eaQty === null || (l.eaQty ?? 0) <= 0),
              qtyWarning: l.qtyWarning?.trim() || null,
              finishedItemCode: l.finishedItemCode?.trim() || null,
              matched: Boolean(l.matched && l.finishedItemCode?.trim()),
              matchReason: l.matchReason?.trim() || null,
            })),
          },
        },
        include: { lines: { orderBy: { lineNo: "asc" } } },
      });

      // R-4: Record edit logs if MASTER overrode any parsed values at accept time
      if (snap) {
        const edits: Array<{
          customerOrderId: string;
          lineNo?: number;
          field: string;
          beforeValue: string | null;
          afterValue: string | null;
          reason: string;
          editedBy: string;
        }> = [];
        if (snap.dueDate && snap.dueDate !== dueDateStr) {
          edits.push({
            customerOrderId: created.id,
            field: "dueDate",
            beforeValue: snap.dueDate,
            afterValue: dueDateStr,
            reason: "접수 확정 시 보정",
            editedBy: input.actor,
          });
        }
        if (snap.orderNo && snap.orderNo !== orderNo) {
          edits.push({
            customerOrderId: created.id,
            field: "orderNo",
            beforeValue: snap.orderNo,
            afterValue: orderNo,
            reason: "접수 확정 시 보정",
            editedBy: input.actor,
          });
        }
        for (const line of created.lines) {
          const orig = snap.lines.find((s) => s.lineNo === line.lineNo);
          if (!orig) continue;
          if ((orig.finishedItemCode || "") !== (line.finishedItemCode || "")) {
            edits.push({
              customerOrderId: created.id,
              lineNo: line.lineNo,
              field: "finishedItemCode",
              beforeValue: orig.finishedItemCode || null,
              afterValue: line.finishedItemCode,
              reason: "접수 확정 시 품번 보정",
              editedBy: input.actor,
            });
          }
          if ((orig.ea ?? null) !== (line.eaQty ?? null)) {
            edits.push({
              customerOrderId: created.id,
              lineNo: line.lineNo,
              field: "eaQty",
              beforeValue: orig.ea !== null ? String(orig.ea) : null,
              afterValue: line.eaQty !== null ? String(line.eaQty) : null,
              reason: "접수 확정 시 수량 보정",
              editedBy: input.actor,
            });
          }
        }
        if (edits.length > 0) {
          await tx.customerOrderEditLog.createMany({ data: edits });
        }
      }

      const updatedQ = await tx.orderIntakeQueueItem.update({
        where: { id: q.id },
        data: {
          status: "ACCEPTED",
          customerKey,
          normalizedOrderNo,
          linkedCustomerOrderId: created.id,
          resolvedBy: input.actor,
          resolvedAt: new Date(),
        },
      });

      return { reused: false, queueItem: updatedQ, order: created };
    } catch (e) {
      // AC-03 / Q01 concurrency: another concurrent request created the order first -> recover from savepoint, link & return 200
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT before_order_insert`;
        const winner =
          (await tx.customerOrder.findUnique({
            where: { customerKey_normalizedOrderNo: { customerKey, normalizedOrderNo } },
            include: { lines: { orderBy: { lineNo: "asc" } } },
          })) ??
          (await tx.customerOrder.findUnique({
            where: { fileSha256 },
            include: { lines: { orderBy: { lineNo: "asc" } } },
          }));
        if (winner) {
          if (snap) {
            const { snapshot: baseline } = await loadBaselineSnapshot(tx, winner);
            const cmp = compareParsedSnapshots(snap, baseline, buildSnapshotFromOrder(winner));
            if (cmp.relation === "CHANGED") {
              const changedQ = await tx.orderIntakeQueueItem.update({
                where: { id: q.id },
                data: {
                  status: "NEEDS_CHANGE_CONFIRM",
                  linkedCustomerOrderId: winner.id,
                  diffSummary: {
                    kind: "ORDER_CHANGED",
                    existingOrderStatus: winner.status,
                    originalDiffs: cmp.originalDiffs,
                    confirmedDiffs: cmp.confirmedDiffs,
                  } as unknown as Prisma.InputJsonValue,
                },
              });
              return { reused: true, changeDetected: true, queueItem: changedQ, order: winner };
            }
          }
          const updatedQ = await tx.orderIntakeQueueItem.update({
            where: { id: q.id },
            data: {
              status: "DUPLICATE_LINKED",
              linkedCustomerOrderId: winner.id,
              resolutionReason: `동시 접수 감지 — 기존 주문(${winner.orderNo})에 중복 연결`,
              resolvedBy: input.actor,
              resolvedAt: new Date(),
            },
          });
          return { reused: true, queueItem: updatedQ, order: winner };
        }
      }
      throw e;
    }
  },
  { maxWait: 10000, timeout: 15000 }
  );
}

export async function resolveQueueItem(input: {
  queueItemId: string;
  targetStatus: "DUPLICATE_LINKED" | "CHANGE_CONFIRMED" | "EXCLUDED";
  reason: string;
  linkedCustomerOrderId?: string | null;
  linkedProductionOrderId?: string | null;
  actor: string;
}) {
  const reason = input.reason.trim();
  if (!reason) {
    throw new OrderIntakeError("REASON_REQUIRED", "처리 사유를 입력하세요.", 400);
  }
  // ADR-003: '확인만 하고 닫기'를 허용하지 않는다. 처리 방법은 resolveOrderChange로만 정한다.
  if (input.targetStatus === "CHANGE_CONFIRMED") {
    throw new OrderIntakeError(
      "ACTION_REQUIRED",
      "변경·취소 요청은 적용, 주문 취소, 기각 중 처리 방법을 선택해야 합니다.",
      400
    );
  }

  return prisma.$transaction(async (tx) => {
    const q = await tx.orderIntakeQueueItem.findUnique({ where: { id: input.queueItemId } });
    if (!q) {
      throw new OrderIntakeError("NOT_FOUND", "대기 큐 항목을 찾을 수 없습니다.", 404);
    }
    if (!canTransitionQueueStatus(q.status as OrderIntakeQueueStatus, input.targetStatus)) {
      throw new OrderIntakeError(
        "INVALID_QUEUE_TRANSITION",
        `현재 상태(${q.status})에서 ${input.targetStatus}(으)로 전환할 수 없습니다.`,
        409
      );
    }

    return tx.orderIntakeQueueItem.update({
      where: { id: q.id },
      data: {
        status: input.targetStatus,
        resolutionReason: reason,
        resolvedBy: input.actor,
        resolvedAt: new Date(),
        ...(input.linkedCustomerOrderId !== undefined
          ? { linkedCustomerOrderId: input.linkedCustomerOrderId || null }
          : {}),
        ...(input.linkedProductionOrderId !== undefined
          ? { linkedProductionOrderId: input.linkedProductionOrderId || null }
          : {}),
      },
      include: {
        document: { select: { id: true, fileName: true, sha256: true, sizeBytes: true } },
        linkedCustomerOrder: { select: { id: true, orderNo: true, status: true, productionOrderId: true } },
        linkedProductionOrder: { select: { id: true, orderNo: true } },
      },
    });
  });
}

export async function reparseQueueItem(input: { queueItemId: string; actor: string }) {
  const q = await prisma.orderIntakeQueueItem.findUnique({
    where: { id: input.queueItemId },
    include: { document: true },
  });
  if (!q) {
    throw new OrderIntakeError("NOT_FOUND", "대기 큐 항목을 찾을 수 없습니다.", 404);
  }
  if (!q.document) {
    throw new OrderIntakeError("NO_DOCUMENT", "원본 PDF가 연결되지 않은 항목입니다.", 400);
  }
  if (
    q.status === "ACCEPTED" ||
    q.status === "DUPLICATE_LINKED" ||
    q.status === "CHANGE_CONFIRMED" ||
    q.status === "EXCLUDED"
  ) {
    throw new OrderIntakeError("ALREADY_CLOSED", "이미 종료된 큐 항목은 재추출할 수 없습니다.", 409);
  }
  if (q.status === "NEEDS_CHANGE_CONFIRM" || q.status === "NEEDS_PRODUCTION_ADJUST") {
    throw new OrderIntakeError("CHANGE_CONFIRM_REQUIRED", "기존 주문의 변경 요청은 재추출할 수 없습니다. 처리 방법을 선택하세요.", 409);
  }

  const items = await prisma.item.findMany({
    where: { ecountCode: { not: null }, isActive: true, kind: "FINISHED" },
    select: { ecountCode: true, name: true, spec: true, kind: true },
  });
  const catalog = items.map((i) => ({
    ecountCode: i.ecountCode!,
    name: i.name,
    spec: i.spec,
    kind: i.kind,
  }));

  const parsed = await parsePoPdfBuffer(new Uint8Array(q.document.contentBytes), catalog);
  const snapshot: ParsedOrderSnapshot = {
    orderNo: parsed.orderNo,
    customerName: parsed.customerName,
    businessNo: parsed.businessNo,
    orderDate: parsed.orderDate,
    dueDate: parsed.dueDate,
    dueDateRaw: parsed.dueDateRaw || undefined,
    hasSplitDelivery: parsed.hasSplitDelivery,
    hasMonthOnlyDue: parsed.hasMonthOnlyDue,
    partialParseBlocked: parsed.partialParseBlocked,
    ocrUsed: parsed.ocrUsed,
    deliveryLocation: parsed.deliveryLocation,
    note: parsed.note,
    lines: parsed.lines.map((l) => ({
      lineNo: l.lineNo,
      rawName: l.rawName,
      spec: l.spec,
      pcs: l.pcs,
      ea: l.ea,
      ct: l.ct,
      needsQtyReview: l.needsQtyReview,
      qtyWarning: l.qtyWarning,
      finishedItemCode: l.finishedItemCode,
      matched: l.matched,
      matchReason: l.matchReason,
    })),
  };

  const classified = classifyParsedQueueStatus(snapshot, {
    spfDkimStatus: q.spfDkimStatus,
  });
  const warnings = [...parsed.warnings];
  for (const r of classified.blockingReasons) {
    if (!warnings.includes(r)) warnings.push(r);
  }

  const customerKey = buildCustomerKey({
    businessNo: parsed.businessNo,
    customerName: parsed.customerName,
  });
  const normalizedOrderNo = normalizeOrderNo(parsed.orderNo);
  const dueDateObj = parsed.dueDate ? parseIsoDateStrict(parsed.dueDate) : null;

  const updated = await prisma.orderIntakeQueueItem.update({
    where: { id: q.id },
    data: {
      status: classified.status,
      customerKey: customerKey !== "UNKNOWN" ? customerKey : q.customerKey,
      customerName: parsed.customerName || q.customerName,
      businessNo: parsed.businessNo || q.businessNo,
      orderNo: parsed.orderNo || q.orderNo,
      normalizedOrderNo: normalizedOrderNo || q.normalizedOrderNo,
      dueDate: dueDateObj ?? q.dueDate,
      dueDateRaw: parsed.dueDateRaw || q.dueDateRaw,
      deliveryLocation: parsed.deliveryLocation || q.deliveryLocation,
      note: parsed.note || q.note,
      hasSplitDelivery: parsed.hasSplitDelivery,
      hasMonthOnlyDue: parsed.hasMonthOnlyDue,
      partialParseBlocked: parsed.partialParseBlocked,
      parsedSnapshot: snapshot as unknown as Prisma.InputJsonValue,
      parseWarnings: warnings as unknown as Prisma.InputJsonValue,
    },
    include: {
      document: { select: { id: true, fileName: true, sha256: true, sizeBytes: true } },
    },
  });

  return { queueItem: updated, parsed };
}

export function normalizeCustomerKeyForOrder(input: {
  businessNo?: string | null;
  ecountCustomerCode?: string | null;
  customerName: string;
  orderNo: string;
}) {
  return {
    customerKey: buildCustomerKey(input),
    normalizedOrderNo: normalizeOrderNo(input.orderNo),
    normalizedBusinessNo: normalizeBusinessNo(input.businessNo),
  };
}
