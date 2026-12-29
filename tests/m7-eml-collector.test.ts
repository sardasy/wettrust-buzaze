import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { parsePoPdfBuffer } from "@/lib/po-pdf-parser";
import { decodeRfc2047Header, parseEmlBuffer } from "@/modules/m7/order-intake";
import { ingestEmlBuffer } from "@/modules/m7/order-intake/infra/mail-collector";

// 업무 DB의 주문을 지우지 않도록, prisma를 불러오기 전에 임시 스키마로 바꿉니다.
const temp = await vi.hoisted(async () => (await import("./support/temp-schema")).createTempSchema("it_eml"));

afterAll(async () => {
  await prisma.$disconnect();
  await temp?.drop();
}, 30_000);

const REAL_EML_DIR = "c:/Users/wettrust/Downloads/23-5월 받은 메일/23-5월 받은 메일";
const REAL_BOARD_215 = join(
  REAL_EML_DIR,
  "일본업무요청  7월6일 CIT출하희망 산헤르스 발주서 게시글이 등록되었습니다. (작업자 박조원)-215.eml"
);
const REAL_BOARD_55 = join(
  REAL_EML_DIR,
  "일본업무요청  23-5월 3차 선적 ETD 230521  ETA 230523 게시글이 등록되었습니다. (작업자 이보라)-55.eml"
);
const REAL_PO_236 = join(REAL_EML_DIR, "RE 23-0530_웨트러스트 발주서 송부-236.eml");
const REAL_PO_237 = join(REAL_EML_DIR, "RE 23-0526_웨트러스트 발주서 송부-237.eml");

describe("m7/order-intake EML parser (Stage 2 & 3 — ECOUNT webmail format)", () => {
  it("coalesces ECOUNT split-UTF-8 RFC 2047 encoded-words without mojibake", () => {
    // Split UTF-8 bytes of "송부" (ec 86 a1 eb b6 80) across two =?utf-8?B?...?= chunks mid-character
    const rawBytes = Buffer.from("RE: 23-0530_웨트러스트 발주서 송부", "utf8");
    const splitAt = rawBytes.length - 4; // intentionally mid-UTF8-char
    const part1 = rawBytes.subarray(0, splitAt).toString("base64");
    const part2 = rawBytes.subarray(splitAt).toString("base64");
    const decoded = decodeRfc2047Header(`=?utf-8?B?${part1}?= =?utf-8?B?${part2}?=`);
    expect(decoded).toBe("RE: 23-0530_웨트러스트 발주서 송부");
    expect(decoded).not.toContain("\uFFFD");
  });

  it("parses all 4 real ECOUNT .eml files cleanly when present on disk", async () => {
    if (!existsSync(REAL_BOARD_215)) return;

    const b215 = parseEmlBuffer(new Uint8Array(await readFile(REAL_BOARD_215)));
    expect(b215.spfDkimStatus).toBe("PASS");
    expect(b215.subject).not.toContain("\uFFFD");
    expect(b215.boardNotice).not.toBeNull();
    expect(b215.boardNotice?.boardName).toBe("일본업무요청");
    expect(b215.boardNotice?.postNo).toBe("173");
    expect(b215.boardNotice?.author).toBe("박조원");
    expect(b215.boardNotice?.viewUrl).toContain("l.ecount.com/");

    const b55 = parseEmlBuffer(new Uint8Array(await readFile(REAL_BOARD_55)));
    expect(b55.spfDkimStatus).toBe("PASS");
    expect(b55.boardNotice?.boardName).toBe("일본업무요청");
    expect(b55.boardNotice?.postNo).toBe("162");
    expect(b55.boardNotice?.author).toBe("이보라");

    const po236 = parseEmlBuffer(new Uint8Array(await readFile(REAL_PO_236)));
    expect(po236.subject).toBe("RE: 23-0530_웨트러스트 발주서 송부");
    expect(po236.subject).not.toContain("\uFFFD");
    const pdfs236 = po236.attachments.filter((a) => a.isPdf);
    expect(pdfs236).toHaveLength(2);
    expect(pdfs236[0].fileName).not.toContain("\uFFFD");
    expect(pdfs236[0].fileName).toContain("인클리어");
    expect(po236.attachments.filter((a) => !a.isPdf)).toHaveLength(2);

    const po237 = parseEmlBuffer(new Uint8Array(await readFile(REAL_PO_237)));
    expect(po237.subject).toBe("RE: 23-0526_웨트러스트 발주서 송부");
    const pdfs237 = po237.attachments.filter((a) => a.isPdf);
    expect(pdfs237).toHaveLength(1);
    expect(pdfs237[0].fileName).toContain("메디수");
    expect(po237.textBody).toContain("이너수 -> 메디수");

    // Verify Wettrust ECOUNT PO PDF table parsing on all 3 real PDFs (품목코드·규격명·PCS·CT, never substituting PCS for EA)
    const catalog = [
      { ecountCode: "MJPI000301C1", name: "INCLEAR 3P", spec: "3PCS", kind: "FINISHED" },
      { ecountCode: "MJPI001001C1", name: "INCLEAR 10P", spec: "10PCS", kind: "FINISHED" },
      { ecountCode: "GCNI001001CB", name: "INCLEAR 10P 보세", spec: "10PCS", kind: "FINISHED" },
      { ecountCode: "MKRIS01201BH", name: "메디수(병원용) 12p", spec: "12PCS", kind: "FINISHED" },
      { ecountCode: "MKRMM01201B0", name: "(마미케티)메디수 12p", spec: "12PCS", kind: "FINISHED" },
    ];
    const pJp = await parsePoPdfBuffer(pdfs236[0].bytes, catalog);
    expect(pJp.orderNo).toBe("WT-20230530-2");
    expect(pJp.orderDate).toBe("2023-05-30");
    expect(pJp.dueDate).toBe("2023-07-06");
    expect(pJp.lines).toHaveLength(2);
    expect(pJp.lines[0].finishedItemCode).toBe("MJPI000301C1");
    expect(pJp.lines[0].pcs).toBe(168480);
    expect(pJp.lines[0].ct).toBe(195);
    expect(pJp.lines[0].ea).toBeNull();
    expect(pJp.lines[0].needsQtyReview).toBe(true);

    const pCn = await parsePoPdfBuffer(pdfs236[1].bytes, catalog);
    expect(pCn.orderNo).toBe("WT-20230530-3");
    expect(pCn.dueDate).toBe("2023-06-29");
    expect(pCn.lines).toHaveLength(1);
    expect(pCn.lines[0].finishedItemCode).toBe("GCNI001001CB");
    expect(pCn.lines[0].pcs).toBe(24000);
    expect(pCn.lines[0].ct).toBe(25);

    const pKr = await parsePoPdfBuffer(pdfs237[0].bytes, catalog);
    expect(pKr.orderNo).toBe("WT-20230526-1");
    expect(pKr.dueDate).toBe("2023-07-28");
    expect(pKr.lines).toHaveLength(2);
    expect(pKr.lines[0].finishedItemCode).toBe("MKRIS01201BH");
    expect(pKr.lines[1].finishedItemCode).toBe("MKRMM01201B0");
  });
});

describe.skipIf(!temp)("m7/order-intake EML ingestion DB integration", () => {
  const createdQueueIds: string[] = [];

  afterAll(async () => {
    if (createdQueueIds.length > 0) {
      await prisma.orderIntakeQueueItem.deleteMany({ where: { id: { in: createdQueueIds } } });
    }
  });

  it("ingests ECOUNT board notification once and deduplicates by boardName#postNo on re-ingestion", async () => {
    const postNo = `99${Date.now().toString().slice(-5)}`;
    const html = `<html><body>
      <p>일본업무요청 &gt; 시험 발주서 게시글이 등록되었습니다. (작업자: 박조원)</p>
      <table>
        <tr><td>게시글번호</td><td>${postNo}</td></tr>
        <tr><td>게시글제목</td><td>7월6일 CIT출하희망 산헤르스 발주서</td></tr>
        <tr><td>작성자</td><td>박조원</td></tr>
        <tr><td>작성일</td><td>2023년 5월 26일 오후 6:18:00</td></tr>
      </table>
      <a href="http://l.ecount.com/TESTLINK12345">수신문서보기</a>
    </body></html>`;
    const emlStr = [
      `From: "(주)웨트러스트" <ecount@ecounterp.com>`,
      `To: jmwon@wettrustglobal.com`,
      `Subject: =?utf-8?B?${Buffer.from(`일본업무요청 > 7월6일 산헤르스 발주서 게시글이 등록되었습니다. (작업자: 박조원)`, "utf8").toString("base64")}?=`,
      `Date: Fri, 26 May 2023 18:18:13 +0900`,
      `Message-ID: <test-board-${postNo}@amail1.ecounterp.com>`,
      `Authentication-Results: wmxa1.ecounterp.com; dkim=pass header.d=ecounterp.com`,
      `Content-Type: text/html; charset="utf-8"`,
      `Content-Transfer-Encoding: base64`,
      ``,
      Buffer.from(html, "utf8").toString("base64"),
    ].join("\r\n");

    const bytes = new Uint8Array(Buffer.from(emlStr, "utf8"));
    const first = await ingestEmlBuffer({ rawBytes: bytes, actor: "system:mail-collector" });
    expect(first.kind).toBe("BOARD_LINK");
    expect(first.spfDkimStatus).toBe("PASS");
    expect(first.boardNotice?.reused).toBe(false);
    expect(first.boardNotice?.dedupeKey).toBe(`board:일본업무요청#${postNo}`);
    if (first.bodyQueueItemId) createdQueueIds.push(first.bodyQueueItemId);

    // Re-ingest exact same board notice -> deduped (reused: true)
    const second = await ingestEmlBuffer({ rawBytes: bytes, actor: "system:mail-collector" });
    expect(second.kind).toBe("BOARD_LINK");
    expect(second.boardNotice?.reused).toBe(true);
    expect(second.bodyQueueItemId).toBe(first.bodyQueueItemId);
  });

  it("ingests attachment-less cancel email with dkim=fail as NEEDS_BODY_REVIEW with spfDkimStatus=FAIL", async () => {
    const msgId = `<test-cancel-${Date.now()}@example.com>`;
    const emlStr = [
      `From: buyer@example.com`,
      `To: scm@wettrustglobal.com`,
      `Subject: =?utf-8?B?${Buffer.from("발주 취소 요청 건", "utf8").toString("base64")}?=`,
      `Date: Thu, 24 Dec 2026 10:00:00 +0900`,
      `Message-ID: ${msgId}`,
      `Authentication-Results: mx.example.com; dkim=fail; spf=fail`,
      `Content-Type: text/plain; charset="utf-8"`,
      `Content-Transfer-Encoding: base64`,
      ``,
      Buffer.from("기존 발주서 전량 취소 요청드립니다.", "utf8").toString("base64"),
    ].join("\r\n");

    const res = await ingestEmlBuffer({
      rawBytes: new Uint8Array(Buffer.from(emlStr, "utf8")),
      actor: "system:mail-collector",
    });
    expect(res.kind).toBe("MAIL_BODY");
    expect(res.spfDkimStatus).toBe("FAIL");
    expect(res.bodyQueueItemId).toBeTruthy();
    if (res.bodyQueueItemId) createdQueueIds.push(res.bodyQueueItemId);
  });
});
