import { prisma } from "@/lib/prisma";
import { parseEmlBuffer } from "../eml-parser";
import { enqueueBodyReview, enqueuePdfIntake, OrderIntakeError } from "./service";

const MAX_PDF_BYTES = 10 * 1024 * 1024;

function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

export interface IngestEmlResult {
  kind: "BOARD_LINK" | "MAIL_PDF" | "MAIL_BODY";
  messageId: string;
  subject: string;
  fromAddress: string;
  spfDkimStatus: string;
  boardNotice?: {
    boardName: string;
    postNo: string;
    postTitle: string;
    author: string;
    viewUrl: string;
    dedupeKey: string;
    reused: boolean;
  };
  pdfResults: Array<{
    index: number;
    fileName: string;
    queueItemId?: string;
    status?: string;
    suppressedExcluded?: boolean;
    error?: string;
  }>;
  skippedAttachments: string[];
  bodyQueueItemId?: string;
}

/**
 * Ingest a raw RFC 2822 .eml email into the Order Intake Queue.
 * Handles:
 * 1) ECOUNT board notification emails (Stage 3: deduped by boardName#postNo, stores viewUrl)
 * 2) Emails with 1+ PDF attachments (Stage 2: per-attachment isolation, 10MB & %PDF- check)
 * 3) Attachment-less cancel/change emails (P-4: MAIL_BODY -> NEEDS_BODY_REVIEW)
 */
export async function ingestEmlBuffer(input: {
  rawBytes: Uint8Array;
  fileName?: string;
  sourceRefPrefix?: string;
  actor?: string;
  onlyAttachmentIndices?: number[];
}): Promise<IngestEmlResult> {
  const actor = input.actor ?? "system:mail-collector";
  const eml = parseEmlBuffer(input.rawBytes);
  const msgRef = input.sourceRefPrefix || eml.messageId || input.fileName || `eml:${Date.now()}`;

  // 1. ECOUNT Board Notification (Stage 3)
  if (eml.boardNotice) {
    const existing = await prisma.orderIntakeQueueItem.findFirst({
      where: { sourceType: "BOARD_LINK", sourceRef: eml.boardNotice.dedupeKey },
      orderBy: { receivedAt: "desc" },
    });
    if (existing) {
      return {
        kind: "BOARD_LINK",
        messageId: eml.messageId,
        subject: eml.subject,
        fromAddress: eml.fromAddress,
        spfDkimStatus: eml.spfDkimStatus,
        boardNotice: { ...eml.boardNotice, reused: true },
        pdfResults: [],
        skippedAttachments: [],
        bodyQueueItemId: existing.id,
      };
    }

    const q = await enqueueBodyReview({
      sourceType: "BOARD_LINK",
      sourceRef: eml.boardNotice.dedupeKey,
      senderAddress: eml.fromAddress,
      mailSubject: `[${eml.boardNotice.boardName} #${eml.boardNotice.postNo}] ${eml.boardNotice.postTitle}`,
      mailBody: `게시판: ${eml.boardNotice.boardName} | 번호: #${eml.boardNotice.postNo} | 작성자: ${eml.boardNotice.author || "-"} | 작성일: ${eml.boardNotice.postedAtText || "-"}\n수신문서보기: ${eml.boardNotice.viewUrl}`,
      spfDkimStatus: eml.spfDkimStatus,
      actor,
    });

    return {
      kind: "BOARD_LINK",
      messageId: eml.messageId,
      subject: eml.subject,
      fromAddress: eml.fromAddress,
      spfDkimStatus: eml.spfDkimStatus,
      boardNotice: { ...eml.boardNotice, reused: false },
      pdfResults: [],
      skippedAttachments: [],
      bodyQueueItemId: q.id,
    };
  }

  // 2. Email with PDF attachments (Stage 2 — per-attachment isolation)
  const pdfAtts = eml.attachments.filter((a) => a.isPdf);
  const skippedAttachments = eml.attachments.filter((a) => !a.isPdf).map((a) => a.fileName);

  if (pdfAtts.length > 0) {
    const allowedIdx = input.onlyAttachmentIndices ? new Set(input.onlyAttachmentIndices) : null;
    const pdfResults: IngestEmlResult["pdfResults"] = [];
    for (const att of pdfAtts) {
      if (allowedIdx && !allowedIdx.has(att.index)) continue;
      if (att.sizeBytes === 0 || att.sizeBytes > MAX_PDF_BYTES) {
        pdfResults.push({
          index: att.index,
          fileName: att.fileName,
          error: `PDF 크기 제한 초과 (${att.sizeBytes} bytes, 최대 10MB)`,
        });
        continue;
      }
      if (!hasPdfMagicHeader(att.bytes)) {
        pdfResults.push({
          index: att.index,
          fileName: att.fileName,
          error: "유효한 PDF 헤더(%PDF-)가 없습니다.",
        });
        continue;
      }

      try {
        const res = await enqueuePdfIntake({
          fileName: att.fileName,
          bytes: att.bytes,
          sourceType: "MAIL_PDF",
          sourceRef: `${msgRef}#att-${att.index}`,
          senderAddress: eml.fromAddress,
          mailSubject: eml.subject,
          spfDkimStatus: eml.spfDkimStatus,
          actor,
        });
        pdfResults.push({
          index: att.index,
          fileName: att.fileName,
          queueItemId: res.queueItem.id,
          status: res.queueItem.status,
          suppressedExcluded: res.suppressedExcluded,
        });
      } catch (e) {
        pdfResults.push({
          index: att.index,
          fileName: att.fileName,
          error: e instanceof OrderIntakeError ? e.message : e instanceof Error ? e.message : "첨부 처리 실패",
        });
      }
    }

    return {
      kind: "MAIL_PDF",
      messageId: eml.messageId,
      subject: eml.subject,
      fromAddress: eml.fromAddress,
      spfDkimStatus: eml.spfDkimStatus,
      pdfResults,
      skippedAttachments,
    };
  }

  // 3. Attachment-less mail (P-4: MAIL_BODY -> NEEDS_BODY_REVIEW)
  const existingBody = eml.messageId
    ? await prisma.orderIntakeQueueItem.findFirst({
        where: { sourceType: "MAIL_BODY", sourceRef: eml.messageId },
      })
    : null;
  if (existingBody) {
    return {
      kind: "MAIL_BODY",
      messageId: eml.messageId,
      subject: eml.subject,
      fromAddress: eml.fromAddress,
      spfDkimStatus: eml.spfDkimStatus,
      pdfResults: [],
      skippedAttachments,
      bodyQueueItemId: existingBody.id,
    };
  }

  const bodyQ = await enqueueBodyReview({
    sourceType: "MAIL_BODY",
    sourceRef: eml.messageId || msgRef,
    senderAddress: eml.fromAddress,
    mailSubject: eml.subject || "(제목 없음)",
    mailBody: eml.textBody || "(본문 없음)",
    spfDkimStatus: eml.spfDkimStatus,
    actor,
  });

  return {
    kind: "MAIL_BODY",
    messageId: eml.messageId,
    subject: eml.subject,
    fromAddress: eml.fromAddress,
    spfDkimStatus: eml.spfDkimStatus,
    pdfResults: [],
    skippedAttachments,
    bodyQueueItemId: bodyQ.id,
  };
}
