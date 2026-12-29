import { NextResponse } from "next/server";
import { getM7, requireM7User, toM7Response, withM7Transaction } from "@/modules/m7/planning-app/infra/runtime";
import { OPEN_ORDER_CHANGE_STATUSES, QUEUE_STATUS_LABELS } from "@/modules/m7/order-intake";
import { kstDate } from "@/modules/m7/shared/time";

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

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const body = (await req.json().catch(() => ({}))) as {
      manufacturerId?: string;
      productionOrderNo?: string;
      orderedOn?: string;
    };

    const manufacturerId = (body.manufacturerId || "").trim();
    if (!manufacturerId) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "생산할 제조소를 선택하세요." },
        { status: 400 }
      );
    }

    const orderedOnStr = (body.orderedOn || kstDate(new Date())).trim();
    const orderedOnDate = parseIsoDateStrict(orderedOnStr);
    if (!orderedOnDate) {
      return NextResponse.json(
        { code: "INVALID_DATE", message: `발주일 형식이 올바르지 않습니다(${orderedOnStr}).` },
        { status: 400 }
      );
    }

    return await withM7Transaction(async (tx) => {
      // Row-level lock prevents concurrent double-click conversion
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "CustomerOrder" WHERE "id" = ${id} FOR UPDATE
      `;
      if (locked.length === 0) {
        return NextResponse.json({ code: "NOT_FOUND", message: "고객 주문을 찾을 수 없습니다." }, { status: 404 });
      }

      const order = await tx.customerOrder.findUniqueOrThrow({
        where: { id },
        include: { lines: { orderBy: { lineNo: "asc" } } },
      });

      if (order.status === "CONVERTED" || order.productionOrderId) {
        return NextResponse.json(
          {
            code: "ALREADY_CONVERTED",
            message: `이미 생산발주로 전환된 주문입니다 (${order.orderNo}).`,
          },
          { status: 409 }
        );
      }

      if (order.status === "CANCELLED") {
        return NextResponse.json(
          { code: "ORDER_CANCELLED", message: "취소된 주문은 생산발주로 전환할 수 없습니다." },
          { status: 400 }
        );
      }

      // ADR-003: 처리하지 않은 변경·취소 요청이 있으면 옛 수량으로 생산이 확정될 수 있어 전환을 막는다.
      const pendingChanges = await tx.orderIntakeQueueItem.findMany({
        where: { linkedCustomerOrderId: id, status: { in: OPEN_ORDER_CHANGE_STATUSES } },
        orderBy: { receivedAt: "asc" },
        select: { id: true, status: true, mailSubject: true, receivedAt: true },
      });
      if (pendingChanges.length > 0) {
        return NextResponse.json(
          {
            code: "PENDING_ORDER_CHANGE",
            message: `처리하지 않은 변경·취소 요청이 ${pendingChanges.length}건 있어 전환할 수 없습니다(${[
              ...new Set(pendingChanges.map((c) => QUEUE_STATUS_LABELS[c.status])),
            ].join(", ")}). 접수 대기 큐에서 먼저 처리하세요.`,
            pendingChanges,
          },
          { status: 409 }
        );
      }

      if (order.lines.length === 0) {
        return NextResponse.json(
          { code: "INVALID_INPUT", message: "전환할 품목 라인이 없습니다." },
          { status: 400 }
        );
      }

      const mfr = await tx.manufacturer.findUnique({ where: { id: manufacturerId, active: true } });
      if (!mfr) {
        return NextResponse.json(
          { code: "INVALID_MANUFACTURER", message: "활성화된 제조소를 찾을 수 없습니다." },
          { status: 400 }
        );
      }

      // 1. Validate EA quantity & needsQtyReview (NEVER substitute PCS!)
      const invalidQtyLines = order.lines
        .filter((l) => l.eaQty === null || !Number.isInteger(l.eaQty) || l.eaQty <= 0 || l.needsQtyReview)
        .map((l) => `${l.lineNo}행 ${l.rawName}${l.spec ? `(${l.spec})` : ""}`);
      if (invalidQtyLines.length > 0) {
        return NextResponse.json(
          {
            code: "INVALID_EA_QTY",
            message: `EA 수량 누락 또는 수량 확인이 필요한 라인이 있어 전환할 수 없습니다(PCS 자동 대입 금지): ${invalidQtyLines.join(", ")}`,
            invalidQtyLines,
          },
          { status: 400 }
        );
      }

      // 2. Validate matched active FINISHED items
      const unmatchedLines = order.lines
        .filter((l) => !l.finishedItemCode?.trim())
        .map((l) => `${l.lineNo}행 ${l.rawName}${l.spec ? `(${l.spec})` : ""}`);
      if (unmatchedLines.length > 0) {
        return NextResponse.json(
          {
            code: "UNMATCHED_ITEMS",
            message: `완제품 품번이 매칭되지 않은 품목이 있습니다: ${unmatchedLines.join(", ")}`,
            unmatchedLines,
          },
          { status: 400 }
        );
      }

      const fgCodes = [...new Set(order.lines.map((l) => l.finishedItemCode!.trim()))];
      const validItems = await tx.item.findMany({
        where: { ecountCode: { in: fgCodes }, isActive: true, kind: "FINISHED" },
        select: { ecountCode: true },
      });
      const validItemSet = new Set(validItems.map((i) => i.ecountCode!));
      const invalidCodes = fgCodes.filter((c) => !validItemSet.has(c));
      if (invalidCodes.length > 0) {
        return NextResponse.json(
          {
            code: "INVALID_FINISHED_ITEM",
            message: `등록되지 않았거나 완제품(FINISHED)이 아닌 품번입니다: ${invalidCodes.join(", ")}`,
            invalidCodes,
          },
          { status: 400 }
        );
      }

      // 3. Validate EFFECTIVE BOM exists for every finished item
      const effectiveBoms = await tx.bomVersion.findMany({
        where: { finishedItemId: { in: fgCodes }, status: "EFFECTIVE" },
        select: { finishedItemId: true },
      });
      const effectiveBomSet = new Set(effectiveBoms.map((b) => b.finishedItemId));
      const missingBoms = fgCodes.filter((c) => !effectiveBomSet.has(c));
      if (missingBoms.length > 0) {
        return NextResponse.json(
          {
            code: "MISSING_EFFECTIVE_BOM",
            message: `적용중(EFFECTIVE) BOM이 없는 품목이 있어 전환할 수 없습니다: ${missingBoms.join(", ")}`,
            missingBoms,
          },
          { status: 400 }
        );
      }

      // 4. Create ProductionOrder + confirm all lines + run MRP atomically
      const prodOrderNo = (body.productionOrderNo || order.orderNo).trim();
      const dupPo = await tx.productionOrder.findUnique({ where: { orderNo: prodOrderNo } });
      if (dupPo) {
        return NextResponse.json(
          { code: "DUPLICATE_ORDER_NO", message: `이미 존재하는 생산발주번호입니다 (${prodOrderNo}).` },
          { status: 409 }
        );
      }

      const createdPo = await tx.productionOrder.create({
        data: {
          orderNo: prodOrderNo,
          manufacturerId,
          orderedOn: orderedOnDate,
          createdBy: user,
          lines: {
            create: order.lines.map((l, idx) => ({
              lineNo: idx + 1,
              finishedItemId: l.finishedItemCode!.trim(),
              orderQty: l.eaQty!,
              dueDate: order.dueDate,
              status: "DRAFT",
            })),
          },
        },
        include: { lines: { orderBy: { lineNo: "asc" } } },
      });

      const { planning } = getM7({ tx });
      for (const line of createdPo.lines) {
        await planning.confirmLine(line.id, user);
      }
      const mrp = await planning.runMrp(user);

      const convertedAt = new Date();
      const updatedOrder = await tx.customerOrder.update({
        where: { id: order.id },
        data: {
          status: "CONVERTED",
          productionOrderId: createdPo.id,
          convertedBy: user,
          convertedAt,
        },
        include: { lines: { orderBy: { lineNo: "asc" } } },
      });

      const confirmedPo = await tx.productionOrder.findUniqueOrThrow({
        where: { id: createdPo.id },
        include: {
          manufacturer: { select: { id: true, code: true, name: true } },
          lines: { orderBy: { lineNo: "asc" } },
        },
      });

      return NextResponse.json(
        {
          customerOrder: updatedOrder,
          productionOrder: confirmedPo,
          mrpRunId: mrp.id,
        },
        { status: 201 }
      );
    });
  } catch (e) {
    const pgCode =
      e && typeof e === "object" && "meta" in e && e.meta && typeof e.meta === "object" && "code" in e.meta
        ? String((e.meta as { code?: unknown }).code)
        : "";
    const prismaCode = e && typeof e === "object" && "code" in e ? String((e as { code?: unknown }).code) : "";
    if (pgCode === "40001" || prismaCode === "P2034" || prismaCode === "P2002") {
      return NextResponse.json(
        { code: "ALREADY_CONVERTED", message: "이미 다른 요청에서 생산발주로 전환 중이거나 전환이 완료되었습니다." },
        { status: 409 }
      );
    }
    return toM7Response(e);
  }
}
