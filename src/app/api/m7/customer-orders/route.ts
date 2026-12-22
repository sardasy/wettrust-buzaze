import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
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
        customerName: o.customerName,
        businessNo: o.businessNo,
        orderDate: o.orderDate ? o.orderDate.toISOString().slice(0, 10) : null,
        dueDate: o.dueDate.toISOString().slice(0, 10),
        deliveryLocation: o.deliveryLocation,
        note: o.note,
        fileName: o.fileName,
        fileSha256: o.fileSha256,
        status: o.status,
        receivedBy: o.receivedBy,
        receivedAt: o.receivedAt.toISOString(),
        convertedBy: o.convertedBy,
        convertedAt: o.convertedAt ? o.convertedAt.toISOString() : null,
        productionOrderId: o.productionOrderId,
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
      orderDate?: string | null;
      dueDate?: string;
      deliveryLocation?: string | null;
      note?: string | null;
      fileName?: string | null;
      fileSha256?: string;
      lines?: CustomerOrderLineInput[];
    };

    const orderNo = (body.orderNo || "").trim();
    const customerName = (body.customerName || "").trim();
    const fileSha256 = (body.fileSha256 || "").trim();
    const dueDateStr = (body.dueDate || "").trim();
    const dueDate = parseIsoDateStrict(dueDateStr);
    const orderDateStr = (body.orderDate || "").trim();
    const orderDate = orderDateStr ? parseIsoDateStrict(orderDateStr) : null;

    if (!orderNo || !customerName || !fileSha256 || !dueDate) {
      return NextResponse.json(
        {
          code: "INVALID_INPUT",
          message: "주문번호, 고객사명, 파일 해시(fileSha256), 유효한 납기일(YYYY-MM-DD)이 필요합니다.",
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

    const [dupBySha, dupByKey] = await Promise.all([
      prisma.customerOrder.findUnique({ where: { fileSha256 }, select: { id: true, orderNo: true } }),
      prisma.customerOrder.findUnique({
        where: { customerName_orderNo: { customerName, orderNo } },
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

    const created = await prisma.customerOrder.create({
      data: {
        orderNo,
        customerName,
        businessNo: body.businessNo?.trim() || null,
        orderDate,
        dueDate,
        deliveryLocation: body.deliveryLocation?.trim() || null,
        note: body.note?.trim() || null,
        fileName: body.fileName?.trim() || null,
        fileSha256,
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
