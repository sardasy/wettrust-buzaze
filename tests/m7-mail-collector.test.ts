import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  classifyAttachmentFailure,
  classifyImapError,
  computeBackoffMinutes,
  planUidFetchRange,
} from "@/modules/m7/order-intake";
import {
  attachPdfToBoardQueueItem,
  pollMailbox,
  retryFailedMessageAttachments,
} from "@/modules/m7/order-intake/infra/collector-engine";
import type { FetchedImapMessage, ImapClientPort } from "@/modules/m7/order-intake/infra/imap-adapter";
import { ingestEmlBuffer } from "@/modules/m7/order-intake/infra/mail-collector";
import { acceptQueueItem } from "@/modules/m7/order-intake/infra/service";

// 업무 DB의 주문을 지우지 않도록, prisma를 불러오기 전에 임시 스키마로 바꿉니다.
const temp = await vi.hoisted(async () => (await import("./support/temp-schema")).createTempSchema("it_mail"));

afterAll(async () => {
  await prisma.$disconnect();
  await temp?.drop();
}, 30_000);

const SAMPLE_PDF_PATH = join(
  process.cwd(),
  "fixtures",
  "m7",
  "노블스_발주요청서_인클리어VA_231212.pdf"
);

/**
 * Build a minimal valid uncompressed PDF with a unique orderNo so parallel Vitest
 * workers never collide on shared CustomerOrder(customerKey, normalizedOrderNo).
 */
function buildUniquePoPdf(orderNo: string): Uint8Array {
  const stream = [
    "BT",
    "/F1 10 Tf",
    "50 760 Td (NO. " + orderNo + ") Tj",
    "0 -20 Td (424-88-01732) Tj",
    "0 -20 Td (INCLEAR VA 6PCS) Tj",
    "ET",
  ].join("\n");
  // Simple valid PDF header + 1 page
  const objects = [
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    "2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj",
    "3 0 obj<</Type/Page/MediaBox[0 0 600 800]/Parent 2 0 R/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>endobj",
    "4 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj",
    `5 0 obj<</Length ${Buffer.byteLength(stream, "utf8")}>>stream\n${stream}\nendstream endobj`,
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, "utf8"));
    body += obj + "\n";
  }
  const xrefPos = Buffer.byteLength(body, "utf8");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, "utf8"));
}

function buildMultipartPdfEml(opts: {
  messageId: string;
  subject: string;
  attachments: Array<{ fileName: string; bytes: Uint8Array }>;
}): Uint8Array {
  const boundary = "----=_Part_Test_Collector_12345";
  const parts: string[] = [
    `From: buyer@novels.co.kr`,
    `To: scm@wettrustglobal.com`,
    `Subject: =?utf-8?B?${Buffer.from(opts.subject, "utf8").toString("base64")}?=`,
    `Date: Thu, 24 Dec 2026 11:00:00 +0900`,
    `Message-ID: ${opts.messageId}`,
    `Authentication-Results: mx.ecounterp.com; dkim=pass; spf=pass`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset="utf-8"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    Buffer.from("발주서 송부드립니다.", "utf8").toString("base64"),
  ];
  for (const att of opts.attachments) {
    const encName = `=?utf-8?B?${Buffer.from(att.fileName, "utf8").toString("base64")}?=`;
    parts.push(
      `--${boundary}`,
      `Content-Type: application/octet-stream; name="${encName}"`,
      `Content-Disposition: attachment; filename="${encName}"`,
      `Content-Transfer-Encoding: base64`,
      ``,
      Buffer.from(att.bytes).toString("base64")
    );
  }
  parts.push(`--${boundary}--`, ``);
  return new Uint8Array(Buffer.from(parts.join("\r\n"), "utf8"));
}

function buildBoardNoticeEml(postNo: string): Uint8Array {
  const html = `<html><body>
    <p>일본업무요청 &gt; 산헤르스 발주서 게시글이 등록되었습니다. (작업자: 박조원)</p>
    <table>
      <tr><td>게시글번호</td><td>${postNo}</td></tr>
      <tr><td>게시글제목</td><td>산헤르스 발주서</td></tr>
      <tr><td>작성자</td><td>박조원</td></tr>
      <tr><td>작성일</td><td>2026년 12월 24일 오후 1:00:00</td></tr>
    </table>
    <a href="http://l.ecount.com/BOARD_${postNo}">수신문서보기</a>
  </body></html>`;
  const str = [
    `From: "(주)웨트러스트" <ecount@ecounterp.com>`,
    `To: scm@wettrustglobal.com`,
    `Subject: =?utf-8?B?${Buffer.from("일본업무요청 > 산헤르스 발주서 게시글이 등록되었습니다. (작업자: 박조원)", "utf8").toString("base64")}?=`,
    `Date: Thu, 24 Dec 2026 13:00:00 +0900`,
    `Message-ID: <board-${postNo}@amail1.ecounterp.com>`,
    `Authentication-Results: wmxa1.ecounterp.com; dkim=pass`,
    `Content-Type: text/html; charset="utf-8"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    Buffer.from(html, "utf8").toString("base64"),
  ].join("\r\n");
  return new Uint8Array(Buffer.from(str, "utf8"));
}

function createMockImapClient(opts: {
  uidValidity: bigint;
  messages: FetchedImapMessage[];
  connectError?: Error;
  delayMs?: number;
}): ImapClientPort {
  return {
    async connect() {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (opts.connectError) throw opts.connectError;
    },
    async openMailboxReadOnly() {
      return { uidValidity: opts.uidValidity, exists: opts.messages.length };
    },
    async fetchSince() {
      return opts.messages;
    },
    async fetchAfterUid(lastUid: bigint) {
      return opts.messages.filter((m) => m.uid > lastUid);
    },
    async close() {},
  };
}

describe("m7/order-intake collector pure rules", () => {
  it("computes exponential backoff capped at 60 minutes", () => {
    expect(computeBackoffMinutes(1, 5)).toBe(5);
    expect(computeBackoffMinutes(2, 5)).toBe(10);
    expect(computeBackoffMinutes(3, 5)).toBe(20);
    expect(computeBackoffMinutes(4, 5)).toBe(40);
    expect(computeBackoffMinutes(5, 5)).toBe(60);
  });

  it("classifies auth vs connection IMAP errors and retryable vs non-retryable attachment failures", () => {
    expect(classifyImapError(new Error("Authentication failed: invalid credentials")).category).toBe("AUTH_ERROR");
    expect(classifyImapError(new Error("ETIMEDOUT connecting to imap")).category).toBe("CONNECTION_ERROR");
    expect(classifyAttachmentFailure("PDF 크기 제한 초과 (12MB)").retryable).toBe(false);
    expect(classifyAttachmentFailure("유효한 PDF 헤더(%PDF-)가 없습니다.").retryable).toBe(false);
    expect(classifyAttachmentFailure("temporary db lock timeout").retryable).toBe(true);
  });

  it("plans SINCE_DATE on first run, AFTER_UID on steady run, and RESCAN_OVERLAP on UIDVALIDITY change", () => {
    const start = new Date("2026-12-20T00:00:00Z");
    const lastOk = new Date("2026-12-24T01:00:00Z");
    const first = planUidFetchRange({
      currentUidValidity: BigInt(100),
      savedUidValidity: null,
      savedLastUid: null,
      startFromDate: start,
      lastSuccessAt: null,
    });
    expect(first.mode).toBe("SINCE_DATE");
    expect(first.uidValidityChanged).toBe(false);

    const steady = planUidFetchRange({
      currentUidValidity: BigInt(100),
      savedUidValidity: BigInt(100),
      savedLastUid: BigInt(42),
      startFromDate: start,
      lastSuccessAt: lastOk,
    });
    expect(steady.mode).toBe("AFTER_UID");
    expect(steady.afterUid).toBe(BigInt(42));

    const changed = planUidFetchRange({
      currentUidValidity: BigInt(200),
      savedUidValidity: BigInt(100),
      savedLastUid: BigInt(42),
      startFromDate: start,
      lastSuccessAt: lastOk,
    });
    expect(changed.mode).toBe("RESCAN_OVERLAP");
    expect(changed.uidValidityChanged).toBe(true);
    expect(changed.rescanRequiredFrom).not.toBeNull();
  });
});

describe.skipIf(!temp)("m7/order-intake mail collector integration (AC-01, AC-02, AC-04, AC-06, AC-07, AC-08)", () => {
  const createdMailboxIds: string[] = [];
  const createdQueueIds: string[] = [];
  const createdOrderIds: string[] = [];

  afterAll(async () => {
    if (createdQueueIds.length > 0) {
      await prisma.orderIntakeQueueItem.deleteMany({ where: { id: { in: createdQueueIds } } });
    }
    if (createdOrderIds.length > 0) {
      await prisma.customerOrder.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    if (createdMailboxIds.length > 0) {
      await prisma.mailCollectorMailbox.deleteMany({ where: { id: { in: createdMailboxIds } } });
    }
  });

  it("AC-01, AC-04, AC-08: polls buyer PDF, blocks concurrent poll with lock, preserves 1 order, handles auth error & UIDVALIDITY rescan", async () => {
    const uniqueOrderNo = `COL-AC01-${Date.now()}`;
    const pdfBytes = buildUniquePoPdf(uniqueOrderNo);
    const pdfSha = createHash("sha256").update(pdfBytes).digest("hex");

    const mb = await prisma.mailCollectorMailbox.create({
      data: {
        name: `test-mb-${Date.now()}`,
        connectionMode: "ECOUNT_IMAP",
        host: "imap.test.local",
        port: 993,
        username: "scm@test.local",
        passwordSecret: "secret",
        folder: "INBOX",
        enabled: true,
        pollIntervalMinutes: 5,
        startFromDate: new Date("2026-12-01T00:00:00Z"),
      },
    });
    createdMailboxIds.push(mb.id);

    const emlBytes = buildMultipartPdfEml({
      messageId: `<po-ac01-${Date.now()}@novels.co.kr>`,
      subject: `${uniqueOrderNo} 인클리어 VA 발주서 송부`,
      attachments: [{ fileName: `${uniqueOrderNo}.PDF`, bytes: pdfBytes }],
    });

    // AC-01 + AC-04: Concurrent scheduled & manual poll -> one succeeds, one SKIPPED_LOCKED
    const [r1, r2] = await Promise.all([
      pollMailbox({
        mailboxId: mb.id,
        trigger: "SCHEDULED",
        actor: "system:mail-collector",
        clientFactory: () =>
          createMockImapClient({
            uidValidity: BigInt(100),
            messages: [{ uid: BigInt(10), rawBytes: emlBytes }],
            delayMs: 120,
          }),
      }),
      new Promise<Awaited<ReturnType<typeof pollMailbox>>>((resolve) =>
        setTimeout(
          () =>
            resolve(
              pollMailbox({
                mailboxId: mb.id,
                trigger: "MANUAL",
                actor: "scm-staff",
                clientFactory: () =>
                  createMockImapClient({
                    uidValidity: BigInt(100),
                    messages: [{ uid: BigInt(10), rawBytes: emlBytes }],
                  }),
              })
            ),
          20
        )
      ),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual(["SKIPPED_LOCKED", "SUCCESS"]);
    const okRun = r1.status === "SUCCESS" ? r1 : r2;
    expect(okRun.fetchedCount).toBe(1);
    expect(okRun.queuedCount).toBe(1);

    // Verify 0 CustomerOrders before MASTER confirmation (AC-01)
    const qItem = await prisma.orderIntakeQueueItem.findFirstOrThrow({
      where: { document: { sha256: pdfSha } },
    });
    createdQueueIds.push(qItem.id);
    expect(qItem.orderNo).toBe(uniqueOrderNo);
    expect(await prisma.customerOrder.count({ where: { fileSha256: pdfSha } })).toBe(0);

    // MASTER accepts with confirmed header/lines -> 1 order created
    const accepted = await acceptQueueItem({
      queueItemId: qItem.id,
      overrides: {
        orderNo: uniqueOrderNo,
        customerName: "㈜노블스",
        businessNo: "424-88-01732",
        dueDate: "2026-12-31",
        lines: [
          {
            lineNo: 1,
            rawName: "인클리어 VA 6P",
            spec: "6PCS",
            pcsQty: 34560,
            eaQty: 5760,
            ctQty: 60,
            needsQtyReview: false,
            finishedItemCode: "MKRIA00601A0",
            matched: true,
          },
        ],
      },
      actor: "scm-staff",
    });
    createdOrderIds.push(accepted.order.id);
    expect(accepted.order.lines).toHaveLength(1);
    expect(accepted.order.lines[0].eaQty).toBe(5760);

    // AC-08 (part 1): IMAP Auth Failure recorded without corrupting checkpoint
    const authFail = await pollMailbox({
      mailboxId: mb.id,
      trigger: "SCHEDULED",
      actor: "system:mail-collector",
      clientFactory: () =>
        createMockImapClient({
          uidValidity: BigInt(100),
          messages: [],
          connectError: new Error("Authentication failed: bad password"),
        }),
    });
    expect(authFail.status).toBe("AUTH_ERROR");
    expect(authFail.errorStage).toBe("AUTH");

    // AC-08 (part 2): UIDVALIDITY changes (100 -> 200) -> overlap rescan deduplicates cleanly (0 dup orders!)
    const rescan = await pollMailbox({
      mailboxId: mb.id,
      trigger: "MANUAL",
      actor: "scm-staff",
      clientFactory: () =>
        createMockImapClient({
          uidValidity: BigInt(200),
          messages: [{ uid: BigInt(1), rawBytes: emlBytes }],
        }),
    });
    expect(rescan.status).toBe("SUCCESS");
    expect(rescan.uidValidityChanged).toBe(true);
    expect(rescan.rescanRequiredFrom).not.toBeNull();
    expect(rescan.duplicateCount).toBe(1);
    expect(await prisma.customerOrder.count({ where: { fileSha256: pdfSha } })).toBe(1);
  });

  it("AC-02: ECOUNT board notice dedupes on re-arrival and continues on same queue item when MASTER attaches PDF", async () => {
    const postNo = `77${Date.now().toString().slice(-5)}`;
    const mb = await prisma.mailCollectorMailbox.create({
      data: {
        name: `test-board-mb-${Date.now()}`,
        connectionMode: "FORWARDED_IMAP",
        host: "imap.test.local",
        port: 993,
        username: "forward@test.local",
        folder: "INBOX",
        enabled: true,
      },
    });
    createdMailboxIds.push(mb.id);

    const boardEml = buildBoardNoticeEml(postNo);
    const r1 = await pollMailbox({
      mailboxId: mb.id,
      trigger: "SCHEDULED",
      actor: "system:mail-collector",
      clientFactory: () =>
        createMockImapClient({
          uidValidity: BigInt(300),
          messages: [{ uid: BigInt(1), rawBytes: boardEml }],
        }),
    });
    expect(r1.status).toBe("SUCCESS");
    expect(r1.queuedCount).toBe(1);

    const q = await prisma.orderIntakeQueueItem.findFirstOrThrow({
      where: { sourceType: "BOARD_LINK", sourceRef: `board:일본업무요청#${postNo}` },
    });
    createdQueueIds.push(q.id);
    expect(q.status).toBe("NEEDS_BODY_REVIEW");

    // Re-receive same board notice with a new UID -> still 1 queue item
    const r2 = await pollMailbox({
      mailboxId: mb.id,
      trigger: "SCHEDULED",
      actor: "system:mail-collector",
      clientFactory: () =>
        createMockImapClient({
          uidValidity: BigInt(300),
          messages: [{ uid: BigInt(2), rawBytes: buildBoardNoticeEml(postNo) }],
        }),
    });
    expect(r2.duplicateCount).toBe(1);
    const count = await prisma.orderIntakeQueueItem.count({
      where: { sourceType: "BOARD_LINK", sourceRef: `board:일본업무요청#${postNo}` },
    });
    expect(count).toBe(1);

    // MASTER attaches PDF downloaded from ECOUNT board -> SAME queue item updated with documentId
    const basePdf = new Uint8Array(await readFile(SAMPLE_PDF_PATH));
    const attachedPdf = new Uint8Array(
      Buffer.concat([Buffer.from(basePdf), Buffer.from(`\n% board-att-${Date.now()}\n`, "utf8")])
    );
    const attached = await attachPdfToBoardQueueItem({
      queueItemId: q.id,
      fileName: "산헤르스_발주서.pdf",
      bytes: attachedPdf,
      actor: "scm-staff",
    });
    expect(attached.queueItem.id).toBe(q.id);
    expect(attached.queueItem.documentId).toBe(attached.document.id);
    expect(attached.queueItem.orderNo).toBe("novels-23-1212-01");
  });

  it("AC-06 & AC-07: partial attachment failure retries only failed attachment (0 dup of OK attachment), and crash before checkpoint recovers with 0 loss", async () => {
    const basePdf = new Uint8Array(await readFile(SAMPLE_PDF_PATH));
    const pdf1 = new Uint8Array(Buffer.concat([Buffer.from(basePdf), Buffer.from(`\n% att1-${Date.now()}\n`)]));
    const pdf2 = new Uint8Array(Buffer.concat([Buffer.from(basePdf), Buffer.from(`\n% att2-${Date.now()}\n`)]));

    const mb = await prisma.mailCollectorMailbox.create({
      data: {
        name: `test-ac06-07-${Date.now()}`,
        connectionMode: "ECOUNT_IMAP",
        host: "imap.test.local",
        port: 993,
        username: "ac06@test.local",
        folder: "INBOX",
        enabled: true,
      },
    });
    createdMailboxIds.push(mb.id);

    const emlMulti = buildMultipartPdfEml({
      messageId: `<multi-${Date.now()}@novels.co.kr>`,
      subject: "다중 PDF 첨부 테스트",
      attachments: [
        { fileName: "정상첨부_1.PDF", bytes: pdf1 },
        { fileName: "재시도첨부_2.PDF", bytes: pdf2 },
      ],
    });

    // AC-07: Simulate crash after raw .eml store and before checkpoint update
    const crashed = await pollMailbox({
      mailboxId: mb.id,
      trigger: "SCHEDULED",
      actor: "system:mail-collector",
      clientFactory: () =>
        createMockImapClient({
          uidValidity: BigInt(500),
          messages: [{ uid: BigInt(77), rawBytes: emlMulti }],
        }),
      onAfterStoreBeforeCheckpoint: () => {
        throw new Error("Simulated abrupt process crash before checkpoint");
      },
    });
    expect(crashed.status).toBe("CONNECTION_ERROR");

    // Raw .eml must already be stored as STORED, and lastUid NOT advanced yet
    const mbAfterCrash = await prisma.mailCollectorMailbox.findUniqueOrThrow({ where: { id: mb.id } });
    expect(mbAfterCrash.lastUid).toBeNull();
    const storedMsg = await prisma.mailCollectorMessage.findFirstOrThrow({ where: { mailboxId: mb.id } });
    expect(storedMsg.status).toBe("STORED");

    // AC-06: Recovery poll simulates attachment #2 failing transiently while attachment #1 succeeds
    let failAtt2Once = true;
    const recovered = await pollMailbox({
      mailboxId: mb.id,
      trigger: "SCHEDULED",
      actor: "system:mail-collector",
      clientFactory: () =>
        createMockImapClient({
          uidValidity: BigInt(500),
          messages: [{ uid: BigInt(77), rawBytes: emlMulti }],
        }),
      ingestOverride: async (args) => {
        const real = await ingestEmlBuffer(args);
        if (failAtt2Once && real.pdfResults.length === 2) {
          failAtt2Once = false;
          // Keep att #1 real queueItemId, simulate transient failure on att #2
          const q2Id = real.pdfResults[1].queueItemId;
          if (q2Id) await prisma.orderIntakeQueueItem.delete({ where: { id: q2Id } });
          return {
            ...real,
            pdfResults: [
              real.pdfResults[0],
              { index: real.pdfResults[1].index, fileName: real.pdfResults[1].fileName, error: "transient timeout" },
            ],
          };
        }
        return real;
      },
    });
    expect(recovered.status).toBe("PARTIAL_ERROR");
    const msgPartial = await prisma.mailCollectorMessage.findUniqueOrThrow({ where: { id: storedMsg.id } });
    expect(msgPartial.status).toBe("PARTIAL_FAILED");
    const att1QueueId = (msgPartial.attachmentResults as Array<{ queueItemId?: string }>)[0]?.queueItemId;
    if (att1QueueId) createdQueueIds.push(att1QueueId);

    // Retry ONLY failed attachment #2 -> attachment #1 untouched (same queueItemId, 0 dup), attachment #2 now OK!
    const retried = await retryFailedMessageAttachments({ messageId: storedMsg.id, actor: "scm-staff" });
    expect(retried.status).toBe("PROCESSED");
    expect(retried.attachmentResults).toHaveLength(2);
    expect(retried.attachmentResults[0].queueItemId).toBe(att1QueueId);
    expect(retried.attachmentResults[1].status).toBe("OK");
    if (retried.attachmentResults[1].queueItemId) {
      createdQueueIds.push(retried.attachmentResults[1].queueItemId);
    }
  });
});
