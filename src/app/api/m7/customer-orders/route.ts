import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { buildCustomerKey, normalizeOrderNo } from "@/modules/m7/order-intake";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

interface CustomerOrderLineInput {
  lineNo?: number;
  rawName?: string;
  spec?: string | null;
  pcsQty?: number | null;
  eaQty?: number | null;
  ctQty?: number | null;
  needsQtyReview?: boolean;
  qtyWarning?: string | null;
  finishedItemCode?: string | null;
  matched?: boolean;
  matchReason?: string | null;
}

function parseIsoDateStrict(value: string): Date | null {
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

function toOptInt(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);
    const statusParam = url.searchParams.get("status")?.trim();
    const statusFilter =
      statusParam === "RECEIVED" || statusParam === "CONVERTED" || statusParam === "CANCELLED"
        ? statusParam
        : undefined;

    const [orders, bomVersions, manufacturers, finishedItems] = await Promise.all([
      prisma.customerOrder.findMany({
        where: statusFilter ? { status: statusFilter } : undefined,
        orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
        include: {
          lines: { orderBy: { lineNo: "asc" } },
          editLogs: { orderBy: { editedAt: "desc" }, take: 50 },
          queueItems: {
            orderBy: { receivedAt: "desc" },
            select: {
              id: true,
              sourceType: true,
              sourceRef: true,
              status: true,
              receivedAt: true,
              documentId: true,
            },
          },
          productionOrder: {
            select: {
              id: true,
              orderNo: true,
              orderedOn: true,
              manufacturer: { select: { id: true, code: true, name: true } },
            },
          },
        },
      }),
      prisma.bomVersion.findMany({
        where: { status: { in: ["EFFECTIVE", "APPROVED", "DRAFT"] } },
        select: { finishedItemId: true, status: true },
      }),
      prisma.manufacturer.findMany({
        where: { active: true },
        orderBy: { code: "asc" },
        select: { id: true, code: true, name: true, kind: true },
      }),
      prisma.item.findMany({
        where: { ecountCode: { not: null }, isActive: true, kind: "FINISHED" },
        orderBy: { ecountCode: "asc" },
        select: { id: true, ecountCode: true, name: true, spec: true },
      }),
    ]);

    const bomStatusByCode = new Map<string, "EFFECTIVE" | "PENDING">();
    for (const bv of bomVersions) {
      if (bv.status === "EFFECTIVE") {
        bomStatusByCode.set(bv.finishedItemId, "EFFECTIVE");
      } else if (!bomStatusByCode.has(bv.finishedItemId)) {
        bomStatusByCode.set(bv.finishedItemId, "PENDING");
      }
    }
    const itemByCode = new Map(finishedItems.map((i) => [i.ecountCode!, i]));

    return NextResponse.json({
      orders: orders.map((o) => ({
        id: o.id,
        orderNo: o.orderNo,
        customerKey: o.customerKey,
        customerName: o.customerName,
        businessNo: o.businessNo,
        ecountCustomerCode: o.ecountCustomerCode,
        ecountOrderNo: o.ecountOrderNo,
        orderDate: o.orderDate ? o.orderDate.toISOString().slice(0, 10) : null,
        dueDate: o.dueDate.toISOString().slice(0, 10),
        dueDateRaw: o.dueDateRaw,
        hasSplitDelivery: o.hasSplitDelivery,
        deliveryLocation: o.deliveryLocation,
        note: o.note,
        documentId: o.documentId,
        fileName: o.fileName,
        fileSha256: o.fileSha256,
        status: o.status,
        receivedBy: o.receivedBy,
        receivedAt: o.receivedAt.toISOString(),
        convertedBy: o.convertedBy,
        convertedAt: o.convertedAt ? o.convertedAt.toISOString() : null,
        productionOrderId: o.productionOrderId,
        editLogs: o.editLogs.map((el) => ({
          id: el.id,
          lineNo: el.lineNo,
          field: el.field,
          beforeValue: el.beforeValue,
          afterValue: el.afterValue,
          reason: el.reason,
          editedBy: el.editedBy,
          editedAt: el.editedAt.toISOString(),
        })),
        queueItems: o.queueItems.map((qi) => ({
          id: qi.id,
          sourceType: qi.sourceType,
          sourceRef: qi.sourceRef,
          status: qi.status,
          documentId: qi.documentId,
          receivedAt: qi.receivedAt.toISOString(),
        })),
        productionOrder: o.productionOrder
          ? {
              id: o.productionOrder.id,
              orderNo: o.productionOrder.orderNo,
              orderedOn: o.productionOrder.orderedOn.toISOString().slice(0, 10),
              manufacturer: o.productionOrder.manufacturer,
            }
          : null,
        totalEaQty: o.lines.reduce((s, l) => s + (l.eaQty ?? 0), 0),
        totalPcsQty: o.lines.reduce((s, l) => s + (l.pcsQty ?? 0), 0),
        totalCtQty: o.lines.reduce((s, l) => s + (l.ctQty ?? 0), 0),
        lines: o.lines.map((l) => {
          const code = l.finishedItemCode?.trim() || "";
          const master = code ? itemByCode.get(code) : undefined;
          const bomStatus = code ? (bomStatusByCode.get(code) ?? "NONE") : "NONE";
          return {
            id: l.id,
            lineNo: l.lineNo,
            rawName: l.rawName,
            spec: l.spec,
            pcsQty: l.pcsQty,
            eaQty: l.eaQty,
            ctQty: l.ctQty,
            needsQtyReview: l.needsQtyReview,
            qtyWarning: l.qtyWarning,
            finishedItemCode: code || null,
            finishedItemName: master?.name ?? null,
            finishedItemSpec: master?.spec ?? null,
            matched: Boolean(master),
            matchReason: l.matchReason,
            bomStatus,
          };
        }),
      })),
      manufacturers,
      finishedItems,
    });
  } catch (e) {
    return toM7Response(e);
  }
}

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json()) as {
      orderNo?: string;
      customerName?: string;
      businessNo?: string | null;
      ecountCustomerCode?: string | null;
      ecountOrderNo?: string | null;
      orderDate?: string | null;
      dueDate?: string;
      dueDateRaw?: string | null;
      hasSplitDelivery?: boolean;
      partialParseBlocked?: boolean;
      confirmOriginalVerified?: boolean;
      confirmSplitDelivery?: boolean;
      deliveryLocation?: string | null;
      note?: string | null;
      documentId?: string | null;
      fileName?: string | null;
      fileSha256?: string;
      lines?: CustomerOrderLineInput[];
    };

    // R-2 & P-5: Server-side blocking for partial parse & split delivery
    if (body.partialParseBlocked && !body.confirmOriginalVerified) {
      return NextResponse.json(
        {
          code: "PARTIAL_PARSE_BLOCKED",
          message: "표 일부만 읽혔을 수 있어 접수가 차단되었습니다. PDF 원본 확인 후 진행하세요.",
        },
        { status: 400 }
      );
    }
    if (body.hasSplitDelivery && !body.confirmSplitDelivery) {
      return NextResponse.json(
        {
          code: "SPLIT_DELIVERY_REVIEW_REQUIRED",
          message: "분할 납기 발주서는 원문 확인 및 납기 확정 후에만 접수할 수 있습니다.",
        },
        { status: 400 }
      );
    }

    const orderNo = (body.orderNo || "").trim();
    const customerName = (body.customerName || "").trim();
    const documentId = body.documentId?.trim() || null;
    let fileSha256 = (body.fileSha256 || "").trim();
    let fileName = body.fileName?.trim() || null;

    // P-1: Prefer server-stored OrderIntakeDocument when documentId is provided
    if (documentId) {
      const doc = await prisma.orderIntakeDocument.findUnique({
        where: { id: documentId },
        select: { id: true, sha256: true, fileName: true },
      });
      if (!doc) {
        return NextResponse.json(
          { code: "DOCUMENT_NOT_FOUND", message: "원본 문서(documentId)를 찾을 수 없습니다." },
          { status: 400 }
        );
      }
      fileSha256 = doc.sha256;
      fileName = doc.fileName;
    }

    const dueDateStr = (body.dueDate || "").trim();
    const dueDate = parseIsoDateStrict(dueDateStr);
    const orderDateStr = (body.orderDate || "").trim();
    const orderDate = orderDateStr ? parseIsoDateStrict(orderDateStr) : null;

    if (!orderNo || !customerName || !fileSha256 || !dueDate) {
      return NextResponse.json(
        {
          code: "INVALID_INPUT",
          message: "주문번호, 고객사명, 원본 문서(documentId/fileSha256), 유효한 납기일(YYYY-MM-DD)이 필요합니다.",
        },
        { status: 400 }
      );
    }

    if (orderDateStr && !orderDate) {
      return NextResponse.json(
        { code: "INVALID_DATE", message: `발행일 형식이 올바르지 않습니다(${orderDateStr}).` },
        { status: 400 }
      );
    }

    const rawLines = Array.isArray(body.lines) ? body.lines : [];
    if (rawLines.length === 0) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "접수할 주문 품목 라인이 1건 이상 필요합니다." },
        { status: 400 }
      );
    }

    const customerKey = buildCustomerKey({
      businessNo: body.businessNo,
      ecountCustomerCode: body.ecountCustomerCode,
      customerName,
    });
    const normalizedOrderNo = normalizeOrderNo(orderNo);

    const [dupBySha, dupByKey] = await Promise.all([
      prisma.customerOrder.findUnique({ where: { fileSha256 }, select: { id: true, orderNo: true } }),
      prisma.customerOrder.findUnique({
        where: { customerKey_normalizedOrderNo: { customerKey, normalizedOrderNo } },
        select: { id: true, orderNo: true },
      }),
    ]);

    if (dupBySha || dupByKey) {
      return NextResponse.json(
        {
          code: "DUPLICATE_ORDER",
          message: dupBySha
            ? `이미 접수된 동일한 발주요청서 파일입니다 (주문번호: ${dupBySha.orderNo}).`
            : `이미 접수된 고객사·주문번호입니다 (${customerName} / ${orderNo}).`,
        },
        { status: 409 }
      );
    }

    const parsedSnapshot = {
      orderNo,
      customerName,
      businessNo: body.businessNo?.trim() || "",
      ecountCustomerCode: body.ecountCustomerCode?.trim() || undefined,
      orderDate: orderDateStr,
      dueDate: dueDateStr,
      dueDateRaw: body.dueDateRaw?.trim() || undefined,
      hasSplitDelivery: Boolean(body.hasSplitDelivery),
      deliveryLocation: body.deliveryLocation?.trim() || "",
      note: body.note?.trim() || "",
      lines: rawLines.map((l, idx) => ({
        lineNo: Number.isInteger(l.lineNo) && (l.lineNo as number) > 0 ? (l.lineNo as number) : idx + 1,
        rawName: (l.rawName || "").trim() || `품목 ${idx + 1}`,
        spec: l.spec?.trim() || "",
        pcs: toOptInt(l.pcsQty),
        ea: toOptInt(l.eaQty),
        ct: toOptInt(l.ctQty),
        needsQtyReview: Boolean(l.needsQtyReview),
        qtyWarning: l.qtyWarning?.trim() || null,
        finishedItemCode: l.finishedItemCode?.trim() || "",
        matched: Boolean(l.finishedItemCode?.trim()),
        matchReason: l.matchReason?.trim() || "",
      })),
    };

    const created = await prisma.customerOrder.create({
      data: {
        orderNo,
        normalizedOrderNo,
        customerKey,
        customerName,
        businessNo: body.businessNo?.trim() || null,
        ecountCustomerCode: body.ecountCustomerCode?.trim() || null,
        ecountOrderNo: body.ecountOrderNo?.trim() || null,
        orderDate,
        dueDate,
        dueDateRaw: body.dueDateRaw?.trim() || null,
        hasSplitDelivery: Boolean(body.hasSplitDelivery),
        deliveryLocation: body.deliveryLocation?.trim() || null,
        note: body.note?.trim() || null,
        documentId,
        fileName,
        fileSha256,
        parsedSnapshot: parsedSnapshot as unknown as Prisma.InputJsonValue,
        status: "RECEIVED",
        receivedBy: user,
        lines: {
          create: rawLines.map((l, idx) => {
            const eaQty = toOptInt(l.eaQty);
            const pcsQty = toOptInt(l.pcsQty);
            const ctQty = toOptInt(l.ctQty);
            const needsQtyReview = Boolean(l.needsQtyReview) || eaQty === null || eaQty <= 0;
            return {
              lineNo: Number.isInteger(l.lineNo) && (l.lineNo as number) > 0 ? (l.lineNo as number) : idx + 1,
              rawName: (l.rawName || "").trim() || `품목 ${idx + 1}`,
              spec: l.spec?.trim() || null,
              pcsQty,
              eaQty: eaQty !== null && eaQty > 0 ? eaQty : null,
              ctQty,
              needsQtyReview,
              qtyWarning: l.qtyWarning?.trim() || (needsQtyReview ? "EA 수량 확인 필요" : null),
              finishedItemCode: l.finishedItemCode?.trim() || null,
              matched: Boolean(l.finishedItemCode?.trim()),
              matchReason: l.matchReason?.trim() || null,
            };
          }),
        },
      },
      include: { lines: { orderBy: { lineNo: "asc" } } },
    });

    return NextResponse.json(created, { status: 201 });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return NextResponse.json(
        { code: "DUPLICATE_ORDER", message: "이미 접수된 발주요청서 파일 또는 고객사·주문번호입니다." },
        { status: 409 }
      );
    }
    return toM7Response(e);
  }
}
