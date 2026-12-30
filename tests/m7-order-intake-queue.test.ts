import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { parsePoPdfLayout, type PdfRow } from "@/lib/po-pdf-parser";
import {
  buildCustomerKey,
  canTransitionQueueStatus,
  classifyParsedQueueStatus,
  compareParsedSnapshots,
  isAllowedBoardLinkUrl,
  normalizeOrderNo,
  type ParsedOrderSnapshot,
} from "@/modules/m7/order-intake";
import {
  acceptQueueItem,
  enqueueBodyReview,
  enqueuePdfIntake,
  resolveQueueItem,
} from "@/modules/m7/order-intake/infra/service";
import { resolveOrderChange } from "@/modules/m7/order-intake/infra/order-change-service";

// 업무 DB의 주문을 지우지 않도록, prisma를 불러오기 전에 임시 스키마로 바꿉니다.
const temp = await vi.hoisted(async () => (await import("./support/temp-schema")).createTempSchema("it_queue"));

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

function makeRow(y: number, cells: Array<[number, string]>): PdfRow {
  return {
    page: 1,
    y,
    cells: cells.map(([x, text]) => ({
      text,
      x,
      xEnd: x + text.length * 6,
      xCenter: x + text.length * 3,
      y,
    })),
  };
}

describe("m7/order-intake pure domain rules (P-2, P-5, P-6, P-7, R-1, R-2, R-8)", () => {
  it("AC-13 / P-6: ㈜노블스 and 주식회사 노블스 with same businessNo produce identical customerKey", () => {
    const k1 = buildCustomerKey({ businessNo: "424-88-01732", customerName: "㈜노블스" });
    const k2 = buildCustomerKey({ businessNo: "4248801732", customerName: "주식회사 노블스" });
    expect(k1).toBe("BIZ:4248801732");
    expect(k2).toBe(k1);
    expect(normalizeOrderNo(" novels-23-1212-01 ")).toBe("NOVELS-23-1212-01");
  });

  it("AC-12 / P-5: split delivery (novels-26-1106-N: 1차 2026년 12월, 3차 2027년 6월) sets hasSplitDelivery and blocks READY_TO_ACCEPT", () => {
    const layout: PdfRow[] = [
      makeRow(800, [[50, "발 주 요 청 서"]]),
      makeRow(770, [[50, "NO. novels-26-1106-N"]]),
      makeRow(740, [[50, "상호"], [120, "㈜노블스"], [300, "등록번호"], [380, "424-88-01732"]]),
      makeRow(700, [[50, "순번"], [120, "품명"], [250, "규격"], [330, "PCS"], [400, "EA"], [470, "CT"]]),
      makeRow(670, [[50, "1"], [120, "인클리어 VA 6P"], [250, "6PCS"], [330, "141120"], [400, "23520"], [470, "245"]]),
      makeRow(620, [[50, "1차 2026년 12월"]]),
      makeRow(605, [[50, "납기요청일자"], [180, "2차 2027년 3월"]]),
      makeRow(590, [[50, "3차 2027년 6월"]]),
    ];

    const parsed = parsePoPdfLayout(layout, [
      { ecountCode: "MKRIA00601A0", name: "INCLEAR VA", spec: "6PCS", kind: "FINISHED" },
    ]);
    expect(parsed.hasSplitDelivery).toBe(true);
    expect(parsed.dueDateExpressions.length).toBeGreaterThanOrEqual(2);

    const classified = classifyParsedQueueStatus({
      orderNo: parsed.orderNo,
      customerName: parsed.customerName,
      businessNo: parsed.businessNo,
      orderDate: parsed.orderDate,
      dueDate: parsed.dueDate,
      dueDateRaw: parsed.dueDateRaw,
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
    });
    expect(classified.status).toBe("NEEDS_PARSE_REVIEW");
    expect(classified.blockingReasons.some((r) => r.includes("분할 납기"))).toBe(true);
  });

  it("R-1: compares incoming parsed snapshot against ORIGINAL parsed snapshot (independent of manual MASTER edit)", () => {
    const original: ParsedOrderSnapshot = {
      orderNo: "PO-R1",
      customerName: "㈜노블스",
      businessNo: "424-88-01732",
      orderDate: "2026-12-01",
      dueDate: "2026-12-31",
      deliveryLocation: "다이아제약",
      note: "",
      lines: [
        {
          lineNo: 1,
          rawName: "인클리어 VA 6P",
          spec: "6PCS",
          pcs: 34560,
          ea: 5760,
          ct: 60,
          needsQtyReview: false,
          qtyWarning: null,
          finishedItemCode: "MKRIA00601A0",
          matched: true,
          matchReason: "exact",
        },
      ],
    };
    const confirmedAfterManualEdit: ParsedOrderSnapshot = {
      ...original,
      lines: [{ ...original.lines[0], ea: 6000 }],
    };

    // Identical re-sent PDF -> IDENTICAL to original, but shows confirmedDiffs for MASTER
    const cmpSame = compareParsedSnapshots(original, original, confirmedAfterManualEdit);
    expect(cmpSame.relation).toBe("IDENTICAL");
    expect(cmpSame.originalDiffs).toHaveLength(0);
    expect(cmpSame.confirmedDiffs.length).toBeGreaterThan(0);

    // Changed PDF (qty changed to 7000, dueDate changed) -> CHANGED
    const changedIncoming: ParsedOrderSnapshot = {
      ...original,
      dueDate: "2027-01-15",
      lines: [{ ...original.lines[0], ea: 7000 }],
    };
    const cmpChanged = compareParsedSnapshots(changedIncoming, original, confirmedAfterManualEdit);
    expect(cmpChanged.relation).toBe("CHANGED");
    expect(cmpChanged.originalDiffs.map((d) => d.field)).toContain("dueDate");
    expect(cmpChanged.originalDiffs.map((d) => d.field)).toContain("line[1].ea");
  });

  it("P-7 & R-8: enforces queue state transitions and ECOUNT board link domain whitelist", () => {
    expect(canTransitionQueueStatus("READY_TO_ACCEPT", "ACCEPTED")).toBe(true);
    expect(canTransitionQueueStatus("NEEDS_CHANGE_CONFIRM", "ACCEPTED")).toBe(false);
    expect(canTransitionQueueStatus("NEEDS_CHANGE_CONFIRM", "CHANGE_CONFIRMED")).toBe(true);
    expect(canTransitionQueueStatus("ACCEPTED", "EXCLUDED")).toBe(false);
    expect(canTransitionQueueStatus("EXCLUDED", "ACCEPTED")).toBe(false);

    expect(isAllowedBoardLinkUrl("https://loginba.ecount.com/ECERP/BOARD/123")).toBe(true);
    expect(isAllowedBoardLinkUrl("https://evil.example.com/phish")).toBe(false);
  });
});

describe.skipIf(!temp)("m7/order-intake DB integration (AC-01, AC-03, AC-04, AC-10, AC-11, AC-14)", () => {
  const createdOrderIds: string[] = [];
  const createdQueueIds: string[] = [];
  const createdDocIds: string[] = [];
  const createdPoIds: string[] = [];

  beforeAll(async () => {
    await prisma.item.createMany({ data: [["MKRIA00601A0", "6PCS"], ["MKRIA01201A0", "12PCS"]].map(([ecountCode, spec]) => ({ ecountCode, spec, name: "INCLEAR VA", kind: "FINISHED" as const })) });
    await prisma.manufacturer.create({ data: { code: "DIA", name: "다이아", kind: "CONTRACT", ecountWarehouseCode: "W-DIA" } });
  });

  afterAll(async () => {
    if (createdQueueIds.length > 0) {
      await prisma.orderIntakeQueueItem.deleteMany({ where: { id: { in: createdQueueIds } } });
    }
    if (createdOrderIds.length > 0) {
      await prisma.customerOrder.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    if (createdPoIds.length > 0) {
      await prisma.productionOrder.deleteMany({ where: { id: { in: createdPoIds } } });
    }
    if (createdDocIds.length > 0) {
      await prisma.orderIntakeDocument.deleteMany({ where: { id: { in: createdDocIds } } });
    }
  });

  it("AC-01, AC-10, AC-03, AC-04: enqueue -> no auto order -> MASTER accept (2 lines, 10,368 EA, 2024-02-06) -> SHA256 match -> 20x concurrent idempotent -> cancel body & reissue", async () => {
    const pdfBytes = new Uint8Array(await readFile(SAMPLE_PDF_PATH));
    const expectedSha = createHash("sha256").update(pdfBytes).digest("hex");

    // Ensure clean slate for this sample file in test DB
    const oldOrders = await prisma.customerOrder.findMany({
      where: { OR: [{ fileSha256: expectedSha }, { normalizedOrderNo: "NOVELS-23-1212-01" }] },
      select: { id: true },
    });
    if (oldOrders.length > 0) {
      const ids = oldOrders.map((o) => o.id);
      await prisma.orderIntakeQueueItem.deleteMany({ where: { linkedCustomerOrderId: { in: ids } } });
      await prisma.customerOrder.deleteMany({ where: { id: { in: ids } } });
    }
    // Temporarily park any pre-existing ProductionOrder with orderNo "novels-23-1212-01" (non-destructive)
    const oldPos = await prisma.productionOrder.findMany({
      where: { orderNo: { equals: "novels-23-1212-01", mode: "insensitive" } },
      select: { id: true, orderNo: true },
    });
    const parkedPos: Array<{ id: string; origOrderNo: string }> = [];
    for (const p of oldPos) {
      await prisma.productionOrder.update({
        where: { id: p.id },
        data: { orderNo: `${p.orderNo}__parked_${Date.now()}` },
      });
      parkedPos.push({ id: p.id, origOrderNo: p.orderNo });
    }
    const oldDoc = await prisma.orderIntakeDocument.findUnique({ where: { sha256: expectedSha } });
    if (oldDoc) {
      await prisma.orderIntakeQueueItem.deleteMany({ where: { documentId: oldDoc.id } });
    }

    try {

    // AC-01: Enqueue PDF -> 0 CustomerOrders created before MASTER confirmation
    const enqueued = await enqueuePdfIntake({
      fileName: "노블스_발주요청서_인클리어VA_231212.pdf",
      bytes: pdfBytes,
      sourceType: "MAIL_PDF",
      sourceRef: "INBOX:100:1",
      actor: "system:mail-collector",
    });
    createdDocIds.push(enqueued.document.id);
    createdQueueIds.push(enqueued.queueItem.id);

    expect(enqueued.suppressedExcluded).toBe(false);
    expect(enqueued.queueItem.status).toBe("READY_TO_ACCEPT");
    const beforeCount = await prisma.customerOrder.count({ where: { fileSha256: expectedSha } });
    expect(beforeCount).toBe(0);

    // AC-03: 20x concurrent accept on same queue item -> exactly 1 order created, idempotent 200 reuse
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        acceptQueueItem({
          queueItemId: enqueued.queueItem.id,
          overrides: { ecountOrderNo: "EC-20231212-001" },
          actor: "scm-staff",
        })
      )
    );
    const uniqueOrderIds = new Set(results.map((r) => r.order.id));
    expect(uniqueOrderIds.size).toBe(1);
    const order = results[0].order;
    createdOrderIds.push(order.id);

    expect(order.lines).toHaveLength(2);
    expect(order.lines.reduce((s, l) => s + (l.eaQty ?? 0), 0)).toBe(10368);
    expect(order.dueDate.toISOString().slice(0, 10)).toBe("2024-02-06");
    expect(order.documentId).toBe(enqueued.document.id);

    // AC-10: Stored original PDF binary SHA-256 matches original file byte-for-byte
    const storedDoc = await prisma.orderIntakeDocument.findUniqueOrThrow({ where: { id: order.documentId! } });
    const storedSha = createHash("sha256").update(storedDoc.contentBytes).digest("hex");
    expect(storedSha).toBe(expectedSha);

    // AC-03: Same PDF arrives again via direct upload -> DUPLICATE_LINKED, arrival source preserved, still 1 order
    const dupArrival = await enqueuePdfIntake({
      fileName: "노블스_발주요청서_인클리어VA_231212.pdf",
      bytes: pdfBytes,
      sourceType: "DIRECT_UPLOAD",
      sourceRef: "direct:reupload",
      actor: "scm-staff",
    });
    createdQueueIds.push(dupArrival.queueItem.id);
    expect(dupArrival.queueItem.status).toBe("DUPLICATE_LINKED");
    expect(dupArrival.queueItem.linkedCustomerOrderId).toBe(order.id);

    // AC-04 (part 1): Body-only cancel request -> NEEDS_BODY_REVIEW linked to order -> CHANGE_CONFIRMED
    const bodyQ = await enqueueBodyReview({
      sourceType: "MAIL_BODY",
      senderAddress: "buyer@novels.co.kr",
      mailSubject: "[취소요청] novels-23-1212-01 취소 부탁드립니다",
      mailBody: "발주번호 novels-23-1212-01 전량 취소 요청합니다.",
      customerName: "주식회사 노블스",
      businessNo: "424-88-01732",
      orderNo: "novels-23-1212-01",
      actor: "system:mail-collector",
    });
    createdQueueIds.push(bodyQ.id);
    expect(bodyQ.status).toBe("NEEDS_BODY_REVIEW");
    expect(bodyQ.linkedCustomerOrderId).toBe(order.id);

    // ADR-003: 확인과 동시에 주문을 취소한다
    const closedBody = await resolveOrderChange({
      queueItemId: bodyQ.id,
      action: "CANCEL_ORDER",
      reason: "담당자 확인 완료",
      actor: "scm-staff",
    });
    expect(closedBody.status).toBe("CHANGE_CONFIRMED");

    // AC-04 (part 2): re-receive the cancelled order's PDF -> NEEDS_CHANGE_CONFIRM (no new order!)
    expect((await prisma.customerOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("CANCELLED");
    const reissue = await enqueuePdfIntake({
      fileName: "노블스_발주요청서_재발행.pdf",
      bytes: pdfBytes,
      sourceType: "MAIL_PDF",
      actor: "system:mail-collector",
    });
    createdQueueIds.push(reissue.queueItem.id);
    expect(reissue.queueItem.status).toBe("NEEDS_CHANGE_CONFIRM");
    expect(reissue.queueItem.linkedCustomerOrderId).toBe(order.id);
    } finally {
      for (const p of parkedPos) {
        await prisma.productionOrder.update({
          where: { id: p.id },
          data: { orderNo: p.origOrderNo },
        });
      }
    }
  });

  it("AC-11: PDF matching an existing ProductionOrder links to it (DUPLICATE_LINKED) with 0 new CustomerOrders", async () => {
    const pdfBytes = new Uint8Array(await readFile(SAMPLE_PDF_PATH));
    const mfr = await prisma.manufacturer.findFirstOrThrow({ where: { active: true } });

    // Clean any CustomerOrder for this sample first
    const expectedSha = createHash("sha256").update(pdfBytes).digest("hex");
    const oldOrders = await prisma.customerOrder.findMany({
      where: { OR: [{ fileSha256: expectedSha }, { normalizedOrderNo: "NOVELS-23-1212-01" }] },
      select: { id: true },
    });
    if (oldOrders.length > 0) {
      const ids = oldOrders.map((o) => o.id);
      await prisma.orderIntakeQueueItem.deleteMany({ where: { linkedCustomerOrderId: { in: ids } } });
      await prisma.customerOrder.deleteMany({ where: { id: { in: ids } } });
    }
    const existingPo = await prisma.productionOrder.findUnique({ where: { orderNo: "novels-23-1212-01" } });
    const po =
      existingPo ??
      (await prisma.productionOrder.create({
        data: {
          orderNo: "novels-23-1212-01",
          manufacturerId: mfr.id,
          orderedOn: new Date("2023-12-12T00:00:00Z"),
          createdBy: "scm-staff",
        },
      }));
    if (!existingPo) createdPoIds.push(po.id);

    const res = await enqueuePdfIntake({
      fileName: "노블스_기존생산발주.pdf",
      bytes: pdfBytes,
      sourceType: "MAIL_PDF",
      actor: "system:mail-collector",
    });
    createdQueueIds.push(res.queueItem.id);
    createdDocIds.push(res.document.id);

    expect(res.queueItem.status).toBe("DUPLICATE_LINKED");
    expect(res.queueItem.linkedProductionOrderId).toBe(po.id);
    expect(res.queueItem.linkedCustomerOrderId).toBeNull();
  });

  it("AC-14: excluded non-PO PDF is suppressed on re-collection and does not re-appear", async () => {
    // Minimal valid single-page blank PDF (not a PO)
    const minimalPdf = Buffer.from(
      "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 200 200]/Parent 2 0 R>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000056 00000 n \n0000000111 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n182\n%%EOF\n"
    );
    const first = await enqueuePdfIntake({
      fileName: "회사소개서_발주서아님.pdf",
      bytes: new Uint8Array(minimalPdf),
      sourceType: "MAIL_PDF",
      actor: "system:mail-collector",
    });
    createdQueueIds.push(first.queueItem.id);
    createdDocIds.push(first.document.id);

    if (first.queueItem.status !== "EXCLUDED") {
      const excluded = await resolveQueueItem({
        queueItemId: first.queueItem.id,
        targetStatus: "EXCLUDED",
        reason: "발주서 아님(회사소개서)",
        actor: "scm-staff",
      });
      expect(excluded.status).toBe("EXCLUDED");
    }

    const second = await enqueuePdfIntake({
      fileName: "회사소개서_발주서아님.pdf",
      bytes: new Uint8Array(minimalPdf),
      sourceType: "MAIL_PDF",
      actor: "system:mail-collector",
    });
    expect(second.suppressedExcluded).toBe(true);
    expect(second.queueItem.status).toBe("EXCLUDED");
  });

  it("Q01 / X-IN-08: 서로 다른 10개 큐가 동일 주문번호를 동시에 수락해도 25P02 오류 없이 주문 1건으로 수렴한다", async () => {
    const sharedOrderNo = "Q01-CROSS-QUEUE-20261229";
    const queueItems = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        prisma.orderIntakeQueueItem.create({
          data: {
            sourceType: "MAIL_PDF",
            sourceRef: `INBOX:Q01:${idx}`,
            status: "READY_TO_ACCEPT",
            createdBy: "system:mail-collector",
            orderNo: sharedOrderNo,
            normalizedOrderNo: sharedOrderNo,
            customerName: "주식회사 노블스",
            businessNo: "424-88-01732",
            customerKey: "BIZ:4248801732",
            dueDate: new Date("2026-12-31T00:00:00.000Z"),
            parsedSnapshot: {
              orderNo: sharedOrderNo,
              customerName: "주식회사 노블스",
              businessNo: "424-88-01732",
              dueDate: "2026-12-31",
              lines: [
                {
                  lineNo: 1,
                  rawName: "인클리어 VA 6P",
                  spec: "6PCS",
                  pcs: 600,
                  ea: 100,
                  ct: null,
                  needsQtyReview: false,
                  qtyWarning: null,
                  finishedItemCode: "MKRIA00601A0",
                  matched: true,
                  matchReason: "EXACT",
                },
              ],
            },
          },
        })
      )
    );
    for (const q of queueItems) createdQueueIds.push(q.id);

    const results = await Promise.all(
      queueItems.map((q) =>
        acceptQueueItem({
          queueItemId: q.id,
          actor: "scm-staff",
        })
      )
    );

    const uniqueOrderIds = new Set(results.map((r) => r.order.id));
    expect(uniqueOrderIds.size).toBe(1);
    const winnerId = results[0].order.id;
    createdOrderIds.push(winnerId);

    const orderCount = await prisma.customerOrder.count({
      where: { normalizedOrderNo: sharedOrderNo },
    });
    expect(orderCount).toBe(1);

    const updatedQueues = await prisma.orderIntakeQueueItem.findMany({
      where: { id: { in: queueItems.map((q) => q.id) } },
    });
    const acceptedCount = updatedQueues.filter((q) => q.status === "ACCEPTED").length;
    const dupLinkedCount = updatedQueues.filter((q) => q.status === "DUPLICATE_LINKED").length;
    expect(acceptedCount).toBe(1);
    expect(dupLinkedCount).toBe(9);
    expect(updatedQueues.every((q) => q.linkedCustomerOrderId === winnerId)).toBe(true);
  });
});
