import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { parsePoPdfBuffer } from "@/lib/po-pdf-parser";
import {
  classifyAttachmentFailure,
  classifyImapError,
  computeBackoffMinutes,
  planUidFetchRange,
} from "../collector-rules";
import { parseEmlBuffer } from "../eml-parser";
import {
  buildCustomerKey,
  classifyParsedQueueStatus,
  compareParsedSnapshots,
  normalizeOrderNo,
} from "../rules";
import type { OrderIntakeQueueStatus, ParsedOrderSnapshot } from "../types";
import { ImapFlowReadOnlyAdapter, type ImapClientPort, type ImapConnectionConfig } from "./imap-adapter";
import { ingestEmlBuffer } from "./mail-collector";
import { loadBaselineSnapshot, OrderIntakeError, parseIsoDateStrict, storeIntakeDocument } from "./service";

const STALE_LOCK_MS = 15 * 60 * 1000;

export interface StoredAttachmentResult {
  index: number;
  fileName: string;
  status: "OK" | "EXCLUDED" | "FAILED";
  queueItemId?: string;
  queueStatus?: string;
  retryable: boolean;
  error?: string;
}

export interface PollMailboxOptions {
  mailboxId: string;
  trigger: "SCHEDULED" | "MANUAL" | "RETRY";
  actor: string;
  clientFactory?: (cfg: ImapConnectionConfig) => ImapClientPort;
  /** Internal test hook to simulate crash after raw .eml store and before checkpoint update (AC-07) */
  onAfterStoreBeforeCheckpoint?: (msgId: string, uid: bigint) => Promise<void> | void;
  /** Internal test hook to override ingestEmlBuffer for partial-failure simulation (AC-06) */
  ingestOverride?: typeof ingestEmlBuffer;
}

export interface PollMailboxResult {
  runId: string;
  status: "SUCCESS" | "AUTH_ERROR" | "CONNECTION_ERROR" | "PARTIAL_ERROR" | "SKIPPED_LOCKED";
  fetchedCount: number;
  queuedCount: number;
  duplicateCount: number;
  failedCount: number;
  uidValidityChanged: boolean;
  rescanRequiredFrom: string | null;
  errorStage: string | null;
  errorMessage: string | null;
}

function resolveMailboxPassword(mb: { passwordSecret: string | null; passwordEnvKey: string | null }): string {
  if (mb.passwordEnvKey && process.env[mb.passwordEnvKey]) {
    return process.env[mb.passwordEnvKey]!;
  }
  return mb.passwordSecret ?? "";
}

async function processStoredMessage(
  msg: {
    id: string;
    mailboxId: string;
    uidValidity: bigint | null;
    uid: bigint | null;
    rawEmlBytes: Uint8Array;
    attachmentResults: unknown;
    retryCount: number;
  },
  actor: string,
  options?: {
    onlyFailedRetryable?: boolean;
    ingestFn?: typeof ingestEmlBuffer;
  }
): Promise<{
  status: "PROCESSED" | "PARTIAL_FAILED" | "FAILED";
  queuedDelta: number;
  dupDelta: number;
  failedDelta: number;
  attachmentResults: StoredAttachmentResult[];
  errorMessage: string | null;
}> {
  const ingestFn = options?.ingestFn ?? ingestEmlBuffer;
  const existingAtts = Array.isArray(msg.attachmentResults)
    ? (msg.attachmentResults as StoredAttachmentResult[])
    : [];

  let onlyIndices: number[] | undefined;
  const preservedOk = new Map<number, StoredAttachmentResult>();
  if (options?.onlyFailedRetryable && existingAtts.length > 0) {
    onlyIndices = [];
    for (const a of existingAtts) {
      if (a.status === "OK" || a.status === "EXCLUDED" || !a.retryable) {
        preservedOk.set(a.index, a);
      } else {
        onlyIndices.push(a.index);
      }
    }
    if (onlyIndices.length === 0) {
      return {
        status: existingAtts.some((a) => a.status === "FAILED") ? "PARTIAL_FAILED" : "PROCESSED",
        queuedDelta: 0,
        dupDelta: 0,
        failedDelta: 0,
        attachmentResults: existingAtts,
        errorMessage: null,
      };
    }
  }

  const sourcePrefix =
    msg.uidValidity !== null && msg.uid !== null
      ? `imap:${msg.mailboxId}:${msg.uidValidity.toString()}:${msg.uid.toString()}`
      : `imap:${msg.mailboxId}:${msg.id}`;

  try {
    const res = await ingestFn({
      rawBytes: new Uint8Array(msg.rawEmlBytes),
      sourceRefPrefix: sourcePrefix,
      actor,
      onlyAttachmentIndices: onlyIndices,
    });

    if (res.kind === "BOARD_LINK") {
      const reused = Boolean(res.boardNotice?.reused);
      await prisma.mailCollectorMessage.update({
        where: { id: msg.id },
        data: {
          status: "PROCESSED",
          attachmentResults: [] as Prisma.InputJsonValue,
          errorStage: null,
          errorMessage: null,
          lastProcessedAt: new Date(),
          ...(options?.onlyFailedRetryable ? { retryCount: msg.retryCount + 1 } : {}),
        },
      });
      return {
        status: "PROCESSED",
        queuedDelta: reused ? 0 : 1,
        dupDelta: reused ? 1 : 0,
        failedDelta: 0,
        attachmentResults: [],
        errorMessage: null,
      };
    }

    if (res.kind === "MAIL_BODY") {
      await prisma.mailCollectorMessage.update({
        where: { id: msg.id },
        data: {
          status: "PROCESSED",
          attachmentResults: [] as Prisma.InputJsonValue,
          errorStage: null,
          errorMessage: null,
          lastProcessedAt: new Date(),
          ...(options?.onlyFailedRetryable ? { retryCount: msg.retryCount + 1 } : {}),
        },
      });
      return {
        status: "PROCESSED",
        queuedDelta: 1,
        dupDelta: 0,
        failedDelta: 0,
        attachmentResults: [],
        errorMessage: null,
      };
    }

    // MAIL_PDF: merge preserved OK attachments with newly processed attachment results
    const mergedMap = new Map<number, StoredAttachmentResult>(preservedOk);
    let queuedDelta = 0;
    let dupDelta = 0;
    let failedDelta = 0;

    for (const pr of res.pdfResults) {
      if (pr.error) {
        const cls = classifyAttachmentFailure(pr.error);
        mergedMap.set(pr.index, {
          index: pr.index,
          fileName: pr.fileName,
          status: "FAILED",
          retryable: cls.retryable,
          error: cls.reason,
        });
        failedDelta++;
      } else if (pr.suppressedExcluded) {
        mergedMap.set(pr.index, {
          index: pr.index,
          fileName: pr.fileName,
          status: "EXCLUDED",
          queueItemId: pr.queueItemId,
          queueStatus: pr.status,
          retryable: false,
        });
        dupDelta++;
      } else {
        mergedMap.set(pr.index, {
          index: pr.index,
          fileName: pr.fileName,
          status: "OK",
          queueItemId: pr.queueItemId,
          queueStatus: pr.status,
          retryable: false,
        });
        if (pr.status === "DUPLICATE_LINKED") dupDelta++;
        else queuedDelta++;
      }
    }

    const merged = [...mergedMap.values()].sort((a, b) => a.index - b.index);
    const hasFailed = merged.some((a) => a.status === "FAILED");
    const hasOk = merged.some((a) => a.status === "OK" || a.status === "EXCLUDED");
    const nextStatus = hasFailed ? (hasOk ? "PARTIAL_FAILED" : "FAILED") : "PROCESSED";
    const errMsg = hasFailed
      ? merged
          .filter((a) => a.status === "FAILED")
          .map((a) => `${a.fileName}: ${a.error}`)
          .join(" / ")
      : null;

    await prisma.mailCollectorMessage.update({
      where: { id: msg.id },
      data: {
        status: nextStatus,
        attachmentResults: merged as unknown as Prisma.InputJsonValue,
        errorStage: hasFailed ? "PARSE_ATTACHMENT" : null,
        errorMessage: errMsg,
        lastProcessedAt: new Date(),
        ...(options?.onlyFailedRetryable ? { retryCount: msg.retryCount + 1 } : {}),
      },
    });

    return {
      status: nextStatus,
      queuedDelta,
      dupDelta,
      failedDelta,
      attachmentResults: merged,
      errorMessage: errMsg,
    };
  } catch (e) {
    const errMsg = e instanceof Error ? e.message : "EML 처리 중 오류";
    await prisma.mailCollectorMessage.update({
      where: { id: msg.id },
      data: {
        status: "FAILED",
        errorStage: "INGEST_EML",
        errorMessage: errMsg,
        lastProcessedAt: new Date(),
        ...(options?.onlyFailedRetryable ? { retryCount: msg.retryCount + 1 } : {}),
      },
    });
    return {
      status: "FAILED",
      queuedDelta: 0,
      dupDelta: 0,
      failedDelta: 1,
      attachmentResults: existingAtts,
      errorMessage: errMsg,
    };
  }
}

export async function pollMailbox(opts: PollMailboxOptions): Promise<PollMailboxResult> {
  const mb = await prisma.mailCollectorMailbox.findUnique({ where: { id: opts.mailboxId } });
  if (!mb) {
    throw new OrderIntakeError("NOT_FOUND", "수신함 설정을 찾을 수 없습니다.", 404);
  }

  // Acquire single-flight lock atomically (prevents scheduled + manual overlap on same mailbox)
  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_LOCK_MS);
  const lockId = `${opts.trigger}:${opts.actor}:${now.getTime()}`;
  const acquired = await prisma.mailCollectorMailbox.updateMany({
    where: {
      id: mb.id,
      OR: [{ isRunning: false }, { lockedAt: { lt: staleBefore } }, { lockedAt: null }],
    },
    data: { isRunning: true, lockedAt: now, lockOwner: lockId },
  });

  if (acquired.count === 0) {
    const skippedRun = await prisma.mailCollectorRun.create({
      data: {
        mailboxId: mb.id,
        trigger: opts.trigger,
        actor: opts.actor,
        status: "SKIPPED_LOCKED",
        uidValidityBefore: mb.uidValidity,
        uidValidityAfter: mb.uidValidity,
        lastUidBefore: mb.lastUid,
        lastUidAfter: mb.lastUid,
        errorMessage: "동일 수신함에서 이미 수집 작업이 실행 중입니다.",
        finishedAt: new Date(),
      },
    });
    return {
      runId: skippedRun.id,
      status: "SKIPPED_LOCKED",
      fetchedCount: 0,
      queuedCount: 0,
      duplicateCount: 0,
      failedCount: 0,
      uidValidityChanged: false,
      rescanRequiredFrom: mb.rescanRequiredFrom ? mb.rescanRequiredFrom.toISOString() : null,
      errorStage: null,
      errorMessage: skippedRun.errorMessage,
    };
  }

  const run = await prisma.mailCollectorRun.create({
    data: {
      mailboxId: mb.id,
      trigger: opts.trigger,
      actor: opts.actor,
      status: "RUNNING",
      uidValidityBefore: mb.uidValidity,
      lastUidBefore: mb.lastUid,
    },
  });

  let client: ImapClientPort | null = null;
  let fetchedCount = 0;
  let queuedCount = 0;
  let duplicateCount = 0;
  let failedCount = 0;
  let nextUidValidity = mb.uidValidity;
  let nextLastUid = mb.lastUid;
  let uidValidityChanged = false;
  let rescanRequiredFrom: Date | null = mb.rescanRequiredFrom;

  try {
    // 1. Recover any previously STORED (crash-interrupted) messages first (AC-07)
    const pendingStored = await prisma.mailCollectorMessage.findMany({
      where: { mailboxId: mb.id, status: "STORED" },
      orderBy: [{ createdAt: "asc" }],
    });
    for (const sm of pendingStored) {
      const r = await processStoredMessage(sm, opts.actor, { ingestFn: opts.ingestOverride });
      queuedCount += r.queuedDelta;
      duplicateCount += r.dupDelta;
      failedCount += r.failedDelta;
    }

    // 2. Connect read-only to IMAP
    const cfg: ImapConnectionConfig = {
      host: mb.host,
      port: mb.port,
      secure: mb.secure,
      username: mb.username,
      password: resolveMailboxPassword(mb),
    };
    client = opts.clientFactory ? opts.clientFactory(cfg) : new ImapFlowReadOnlyAdapter(cfg);

    await client.connect();
    const opened = await client.openMailboxReadOnly(mb.folder);
    const plan = planUidFetchRange({
      currentUidValidity: opened.uidValidity,
      savedUidValidity: mb.uidValidity,
      savedLastUid: mb.lastUid,
      startFromDate: mb.startFromDate,
      lastSuccessAt: mb.lastSuccessAt,
      now,
    });

    uidValidityChanged = plan.uidValidityChanged;
    nextUidValidity = opened.uidValidity;
    if (plan.uidValidityChanged) {
      nextLastUid = null;
      rescanRequiredFrom = plan.rescanRequiredFrom;
    }

    const fetched =
      plan.mode === "AFTER_UID" && plan.afterUid !== undefined
        ? await client.fetchAfterUid(plan.afterUid)
        : await client.fetchSince(plan.sinceDate ?? new Date(now.getTime() - 24 * 60 * 60 * 1000));

    fetchedCount = fetched.length;

    for (const item of fetched) {
      const rawSha256 = createHash("sha256").update(item.rawBytes).digest("hex");

      // Check IMAP (mailboxId, uidValidity, uid) deduplication
      const existingByUid = await prisma.mailCollectorMessage.findUnique({
        where: {
          mailboxId_uidValidity_uid: {
            mailboxId: mb.id,
            uidValidity: opened.uidValidity,
            uid: item.uid,
          },
        },
      });
      if (existingByUid) {
        duplicateCount++;
        if (nextLastUid === null || item.uid > nextLastUid) {
          nextLastUid = item.uid;
        }
        continue;
      }

      // Check cross-path / UIDVALIDITY-rescan rawSha256 deduplication within same mailbox
      const existingBySha = await prisma.mailCollectorMessage.findFirst({
        where: { mailboxId: mb.id, rawSha256, status: { in: ["PROCESSED", "PARTIAL_FAILED"] } },
      });
      if (existingBySha) {
        duplicateCount++;
        if (nextLastUid === null || item.uid > nextLastUid) {
          nextLastUid = item.uid;
        }
        await prisma.mailCollectorMailbox.update({
          where: { id: mb.id },
          data: { uidValidity: opened.uidValidity, lastUid: nextLastUid },
        });
        continue;
      }

      const parsedMeta = parseEmlBuffer(item.rawBytes);

      // Step A: Persist raw .eml BEFORE advancing checkpoint (crash-safe AC-07!)
      const storedMsg = await prisma.mailCollectorMessage.create({
        data: {
          mailboxId: mb.id,
          uidValidity: opened.uidValidity,
          uid: item.uid,
          messageId: parsedMeta.messageId || null,
          rawSha256,
          rawEmlBytes: Buffer.from(item.rawBytes),
          fromAddress: parsedMeta.fromAddress || null,
          subject: parsedMeta.subject || null,
          receivedAt: parsedMeta.receivedAt ?? item.internalDate ?? new Date(),
          status: "STORED",
        },
      });

      if (opts.onAfterStoreBeforeCheckpoint) {
        await opts.onAfterStoreBeforeCheckpoint(storedMsg.id, item.uid);
      }

      // Step B: Process via existing ingestEmlBuffer
      const res = await processStoredMessage(storedMsg, opts.actor, { ingestFn: opts.ingestOverride });
      queuedCount += res.queuedDelta;
      duplicateCount += res.dupDelta;
      failedCount += res.failedDelta;

      // Step C: Advance checkpoint ONLY AFTER raw .eml and retryable status are persisted
      if (nextLastUid === null || item.uid > nextLastUid) {
        nextLastUid = item.uid;
      }
      await prisma.mailCollectorMailbox.update({
        where: { id: mb.id },
        data: {
          uidValidity: opened.uidValidity,
          lastUid: nextLastUid,
        },
      });
    }

    const finishedAt = new Date();
    const runStatus = failedCount > 0 ? "PARTIAL_ERROR" : "SUCCESS";

    await prisma.mailCollectorMailbox.update({
      where: { id: mb.id },
      data: {
        uidValidity: nextUidValidity,
        lastUid: nextLastUid,
        rescanRequiredFrom: plan.uidValidityChanged ? rescanRequiredFrom : mb.rescanRequiredFrom,
        lastPollAt: finishedAt,
        lastSuccessAt: finishedAt,
        lastFetchedCount: fetchedCount,
        lastFailureCount: failedCount,
        consecutiveFailures: 0,
        backoffUntil: null,
        lastErrorStage: failedCount > 0 ? "PARSE_ATTACHMENT" : null,
        lastErrorMessage: failedCount > 0 ? `첨부 처리 실패 ${failedCount}건 (재시도 가능 여부 확인)` : null,
      },
    });

    await prisma.mailCollectorRun.update({
      where: { id: run.id },
      data: {
        status: runStatus,
        fetchedCount,
        queuedCount,
        duplicateCount,
        failedCount,
        uidValidityAfter: nextUidValidity,
        lastUidAfter: nextLastUid,
        errorStage: failedCount > 0 ? "PARSE_ATTACHMENT" : null,
        errorMessage: failedCount > 0 ? `첨부 처리 실패 ${failedCount}건` : null,
        finishedAt,
      },
    });

    return {
      runId: run.id,
      status: runStatus,
      fetchedCount,
      queuedCount,
      duplicateCount,
      failedCount,
      uidValidityChanged,
      rescanRequiredFrom: rescanRequiredFrom ? rescanRequiredFrom.toISOString() : null,
      errorStage: failedCount > 0 ? "PARSE_ATTACHMENT" : null,
      errorMessage: failedCount > 0 ? `첨부 처리 실패 ${failedCount}건` : null,
    };
  } catch (err) {
    const cls = classifyImapError(err, "FETCH");
    const nextConsecutive = mb.consecutiveFailures + 1;
    const backoffMin = computeBackoffMinutes(nextConsecutive, mb.pollIntervalMinutes);
    const finishedAt = new Date();
    const backoffUntil = cls.retryable ? new Date(finishedAt.getTime() + backoffMin * 60 * 1000) : null;

    await prisma.mailCollectorMailbox.update({
      where: { id: mb.id },
      data: {
        lastPollAt: finishedAt,
        consecutiveFailures: nextConsecutive,
        backoffUntil,
        lastErrorStage: cls.stage,
        lastErrorMessage: cls.message,
      },
    });

    await prisma.mailCollectorRun.update({
      where: { id: run.id },
      data: {
        status: cls.category,
        fetchedCount,
        queuedCount,
        duplicateCount,
        failedCount: failedCount + 1,
        uidValidityAfter: nextUidValidity,
        lastUidAfter: nextLastUid,
        errorStage: cls.stage,
        errorMessage: cls.message,
        finishedAt,
      },
    });

    return {
      runId: run.id,
      status: cls.category,
      fetchedCount,
      queuedCount,
      duplicateCount,
      failedCount: failedCount + 1,
      uidValidityChanged,
      rescanRequiredFrom: rescanRequiredFrom ? rescanRequiredFrom.toISOString() : null,
      errorStage: cls.stage,
      errorMessage: cls.message,
    };
  } finally {
    if (client) {
      await client.close().catch(() => {});
    }
    await prisma.mailCollectorMailbox
      .updateMany({
        where: { id: mb.id, lockOwner: lockId },
        data: { isRunning: false, lockedAt: null, lockOwner: null },
      })
      .catch(() => {});
  }
}

/** AC-06: Retry ONLY failed retryable attachments from stored rawEmlBytes (0 duplicate of succeeded attachments) */
export async function retryFailedMessageAttachments(input: {
  messageId: string;
  actor: string;
  ingestOverride?: typeof ingestEmlBuffer;
}) {
  const msg = await prisma.mailCollectorMessage.findUnique({ where: { id: input.messageId } });
  if (!msg) {
    throw new OrderIntakeError("NOT_FOUND", "수집 메일 기록을 찾을 수 없습니다.", 404);
  }
  const result = await processStoredMessage(msg, input.actor, {
    onlyFailedRetryable: true,
    ingestFn: input.ingestOverride,
  });
  return {
    messageId: msg.id,
    ...result,
  };
}

/**
 * AC-02: Attach a PDF downloaded by MASTER from an ECOUNT board post directly onto
 * the existing BOARD_LINK queue item so processing continues on the same queue item.
 */
export async function attachPdfToBoardQueueItem(input: {
  queueItemId: string;
  fileName: string;
  bytes: Uint8Array;
  actor: string;
}) {
  const q = await prisma.orderIntakeQueueItem.findUnique({ where: { id: input.queueItemId } });
  if (!q) {
    throw new OrderIntakeError("NOT_FOUND", "대기 큐 항목을 찾을 수 없습니다.", 404);
  }
  if (q.sourceType !== "BOARD_LINK") {
    throw new OrderIntakeError("INVALID_SOURCE_TYPE", "게시판 알림(BOARD_LINK) 큐 항목에만 PDF를 첨부할 수 있습니다.", 400);
  }

  const doc = await storeIntakeDocument({
    fileName: input.fileName,
    bytes: input.bytes,
    uploadedBy: input.actor,
  });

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
      "첨부한 PDF 문서를 해석할 수 없습니다. 손상되었거나 암호화된 PDF인지 확인하세요.",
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

  const customerKey = buildCustomerKey({ businessNo: parsed.businessNo, customerName: parsed.customerName });
  const normalizedOrderNo = normalizeOrderNo(parsed.orderNo);
  const dueDateObj = parsed.dueDate ? parseIsoDateStrict(parsed.dueDate) : null;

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

  let nextStatus: OrderIntakeQueueStatus;
  let linkedCustomerOrderId = q.linkedCustomerOrderId;
  let diffSummary: Prisma.InputJsonValue | undefined;
  const warnings = [...parsed.warnings];

  if (existingOrder) {
    linkedCustomerOrderId = existingOrder.id;
    const confirmedSnap: ParsedOrderSnapshot = {
      orderNo: existingOrder.orderNo,
      customerName: existingOrder.customerName,
      businessNo: existingOrder.businessNo ?? "",
      orderDate: existingOrder.orderDate ? existingOrder.orderDate.toISOString().slice(0, 10) : "",
      dueDate: existingOrder.dueDate.toISOString().slice(0, 10),
      deliveryLocation: existingOrder.deliveryLocation ?? "",
      note: existingOrder.note ?? "",
      lines: existingOrder.lines.map((l) => ({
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
    const { snapshot: origSnap } = await loadBaselineSnapshot(prisma, existingOrder);
    const cmp = compareParsedSnapshots(snapshot, origSnap, confirmedSnap);
    if (existingOrder.status === "CANCELLED" || cmp.relation === "CHANGED") {
      nextStatus = "NEEDS_CHANGE_CONFIRM";
      diffSummary = {
        kind: existingOrder.status === "CANCELLED" ? "REISSUE_AFTER_CANCEL" : "ORDER_CHANGED",
        existingOrderStatus: existingOrder.status,
        originalDiffs: cmp.originalDiffs,
        confirmedDiffs: cmp.confirmedDiffs,
      } as unknown as Prisma.InputJsonValue;
    } else {
      nextStatus = "DUPLICATE_LINKED";
      diffSummary = {
        kind: "IDENTICAL_DUPLICATE",
        existingOrderStatus: existingOrder.status,
        originalDiffs: [],
        confirmedDiffs: cmp.confirmedDiffs,
      } as unknown as Prisma.InputJsonValue;
    }
  } else {
    const classified = classifyParsedQueueStatus(snapshot);
    nextStatus = classified.status;
    for (const r of classified.blockingReasons) {
      if (!warnings.includes(r)) warnings.push(r);
    }
  }

  const updated = await prisma.orderIntakeQueueItem.update({
    where: { id: q.id },
    data: {
      documentId: doc.id,
      status: nextStatus,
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
      ...(nextStatus === "DUPLICATE_LINKED"
        ? {
            resolutionReason: "게시판 첨부 PDF가 기존 주문과 동일 — 중복 연결",
            resolvedBy: input.actor,
            resolvedAt: new Date(),
          }
        : {}),
    },
    include: {
      document: { select: { id: true, fileName: true, sha256: true, sizeBytes: true } },
      linkedCustomerOrder: { select: { id: true, orderNo: true, status: true, productionOrderId: true } },
    },
  });

  return { document: doc, queueItem: updated };
}
