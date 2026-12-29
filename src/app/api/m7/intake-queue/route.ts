import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  enqueueBodyReview,
  enqueuePdfIntake,
  OrderIntakeError,
} from "@/modules/m7/order-intake/infra/service";
import { isAllowedBoardLinkUrl } from "@/modules/m7/order-intake";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import type { OrderIntakeQueueStatus, OrderIntakeSourceType, SpfDkimStatus } from "@/modules/m7/order-intake";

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

const VALID_STATUSES = new Set<OrderIntakeQueueStatus>([
  "READY_TO_ACCEPT",
  "NEEDS_PARSE_REVIEW",
  "NEEDS_BODY_REVIEW",
  "NEEDS_CHANGE_CONFIRM",
  "NEEDS_PRODUCTION_ADJUST",
  "ACCEPTED",
  "DUPLICATE_LINKED",
  "CHANGE_CONFIRMED",
  "EXCLUDED",
]);

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);
    const statusParam = url.searchParams.get("status")?.trim() as OrderIntakeQueueStatus | undefined;
    const includeClosed = url.searchParams.get("includeClosed") === "true";

    const where =
      statusParam && VALID_STATUSES.has(statusParam)
        ? { status: statusParam }
        : includeClosed
          ? undefined
          : {
              status: {
                in: [
                  "READY_TO_ACCEPT",
                  "NEEDS_PARSE_REVIEW",
                  "NEEDS_BODY_REVIEW",
                  "NEEDS_CHANGE_CONFIRM",
                  "NEEDS_PRODUCTION_ADJUST",
                ] as OrderIntakeQueueStatus[],
              },
            };

    const [items, countsRaw] = await Promise.all([
      prisma.orderIntakeQueueItem.findMany({
        where,
        orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
        take: 200,
        include: {
          document: { select: { id: true, fileName: true, sha256: true, sizeBytes: true } },
          linkedCustomerOrder: {
            select: {
              id: true,
              orderNo: true,
              customerName: true,
              status: true,
              dueDate: true,
              productionOrderId: true,
            },
          },
          linkedProductionOrder: {
            select: { id: true, orderNo: true, orderedOn: true },
          },
        },
      }),
      prisma.orderIntakeQueueItem.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
    ]);

    const counts: Record<string, number> = {};
    for (const c of countsRaw) counts[c.status] = c._count._all;

    return NextResponse.json({
      items: items.map((q) => ({
        id: q.id,
        sourceType: q.sourceType,
        sourceRef: q.sourceRef,
        senderAddress: q.senderAddress,
        mailSubject: q.mailSubject,
        mailBody: q.mailBody,
        receivedAt: q.receivedAt.toISOString(),
        spfDkimStatus: q.spfDkimStatus,
        documentId: q.documentId,
        document: q.document,
        status: q.status,
        customerKey: q.customerKey,
        customerName: q.customerName,
        businessNo: q.businessNo,
        ecountCustomerCode: q.ecountCustomerCode,
        orderNo: q.orderNo,
        normalizedOrderNo: q.normalizedOrderNo,
        dueDate: q.dueDate ? q.dueDate.toISOString().slice(0, 10) : null,
        dueDateRaw: q.dueDateRaw,
        deliveryLocation: q.deliveryLocation,
        note: q.note,
        hasSplitDelivery: q.hasSplitDelivery,
        hasMonthOnlyDue: q.hasMonthOnlyDue,
        partialParseBlocked: q.partialParseBlocked,
        parsedSnapshot: q.parsedSnapshot,
        parseWarnings: q.parseWarnings ?? [],
        diffSummary: q.diffSummary,
        linkedCustomerOrderId: q.linkedCustomerOrderId,
        linkedCustomerOrder: q.linkedCustomerOrder
          ? {
              ...q.linkedCustomerOrder,
              dueDate: q.linkedCustomerOrder.dueDate.toISOString().slice(0, 10),
            }
          : null,
        linkedProductionOrderId: q.linkedProductionOrderId,
        linkedProductionOrder: q.linkedProductionOrder
          ? {
              ...q.linkedProductionOrder,
              orderedOn: q.linkedProductionOrder.orderedOn.toISOString().slice(0, 10),
            }
          : null,
        resolutionAction: q.resolutionAction,
        resolutionReason: q.resolutionReason,
        resolvedBy: q.resolvedBy,
        resolvedAt: q.resolvedAt ? q.resolvedAt.toISOString() : null,
        createdBy: q.createdBy,
        createdAt: q.createdAt.toISOString(),
      })),
      counts,
    });
  } catch (e) {
    return toM7Response(e);
  }
}

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const contentType = req.headers.get("content-type") ?? "";

    // Multipart PDF upload into intake queue (DIRECT_UPLOAD or MAIL_PDF)
    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        return NextResponse.json(
          { code: "INVALID_INPUT", message: "발주요청서 PDF 파일(file)을 업로드하세요." },
          { status: 400 }
        );
      }
      if (!file.name.toLowerCase().endsWith(".pdf")) {
        return NextResponse.json(
          { code: "INVALID_FILE_TYPE", message: "PDF(.pdf) 파일만 업로드할 수 있습니다." },
          { status: 400 }
        );
      }
      if (file.size === 0 || file.size > MAX_PDF_BYTES) {
        return NextResponse.json(
          { code: "INVALID_FILE_SIZE", message: "PDF 파일 크기는 1바이트 이상 10MB 이하여야 합니다." },
          { status: 413 }
        );
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!hasPdfMagicHeader(bytes)) {
        return NextResponse.json(
          { code: "INVALID_PDF", message: "유효한 PDF 파일 형식이 아닙니다(%PDF- 헤더 누락)." },
          { status: 400 }
        );
      }

      const rawSourceType = String(form.get("sourceType") ?? "DIRECT_UPLOAD").trim();
      const sourceType: OrderIntakeSourceType =
        rawSourceType === "MAIL_PDF" ? "MAIL_PDF" : "DIRECT_UPLOAD";
      const rawSpf = String(form.get("spfDkimStatus") ?? "NOT_APPLICABLE").trim();
      const spfDkimStatus: SpfDkimStatus =
        rawSpf === "PASS" || rawSpf === "WARN" || rawSpf === "FAIL" ? rawSpf : "NOT_APPLICABLE";

      const result = await enqueuePdfIntake({
        fileName: file.name,
        bytes,
        sourceType,
        sourceRef: form.get("sourceRef") ? String(form.get("sourceRef")).trim() : null,
        senderAddress: form.get("senderAddress") ? String(form.get("senderAddress")).trim() : null,
        mailSubject: form.get("mailSubject") ? String(form.get("mailSubject")).trim() : null,
        spfDkimStatus,
        actor: user,
      });

      return NextResponse.json(result, { status: result.suppressedExcluded ? 200 : 201 });
    }

    // JSON body: attachment-less cancel/change mail or ECOUNT board link (P-4 / R-8)
    const body = (await req.json()) as {
      sourceType?: "MAIL_BODY" | "BOARD_LINK";
      sourceRef?: string;
      senderAddress?: string;
      mailSubject?: string;
      mailBody?: string;
      boardUrl?: string;
      spfDkimStatus?: SpfDkimStatus;
      customerName?: string;
      businessNo?: string;
      ecountCustomerCode?: string;
      orderNo?: string;
    };

    const sourceType = body.sourceType === "BOARD_LINK" ? "BOARD_LINK" : "MAIL_BODY";
    if (sourceType === "BOARD_LINK") {
      if (!body.boardUrl || !isAllowedBoardLinkUrl(body.boardUrl)) {
        return NextResponse.json(
          { code: "INVALID_BOARD_URL", message: "게시글 링크는 ECOUNT 공식 도메인만 허용됩니다." },
          { status: 400 }
        );
      }
    }

    const subject = body.mailSubject?.trim() ?? "";
    const mailBody = body.mailBody?.trim() ?? body.boardUrl?.trim() ?? "";
    if (!subject || !mailBody) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "제목(mailSubject)과 본문(mailBody)을 입력하세요." },
        { status: 400 }
      );
    }

    const queueItem = await enqueueBodyReview({
      sourceType,
      sourceRef: body.sourceRef?.trim() || body.boardUrl?.trim() || null,
      senderAddress: body.senderAddress?.trim() || null,
      mailSubject: subject,
      mailBody,
      spfDkimStatus: body.spfDkimStatus ?? "NOT_APPLICABLE",
      customerName: body.customerName,
      businessNo: body.businessNo,
      ecountCustomerCode: body.ecountCustomerCode,
      orderNo: body.orderNo,
      actor: user,
    });

    return NextResponse.json({ queueItem }, { status: 201 });
  } catch (e) {
    if (e instanceof OrderIntakeError) {
      return NextResponse.json({ code: e.code, message: e.message, details: e.details }, { status: e.status });
    }
    return toM7Response(e);
  }
}
