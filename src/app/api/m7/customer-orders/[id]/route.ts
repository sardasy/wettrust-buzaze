import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

interface LinePatch {
  id: string;
  finishedItemCode?: string | null;
  eaQty?: number | null;
  needsQtyReview?: boolean;
}

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const body = (await req.json()) as {
      status?: "CANCELLED";
      lines?: LinePatch[];
    };

    const existing = await prisma.customerOrder.findUnique({
      where: { id },
      include: { lines: true },
    });
    if (!existing) {
      return NextResponse.json({ code: "NOT_FOUND", message: "주문을 찾을 수 없습니다." }, { status: 404 });
    }
    if (existing.status === "CONVERTED") {
      return NextResponse.json(
        { code: "ALREADY_CONVERTED", message: "이미 생산발주로 전환된 주문은 수정할 수 없습니다." },
        { status: 409 }
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (Array.isArray(body.lines) && body.lines.length > 0) {
        const lineIds = new Set(existing.lines.map((l) => l.id));
        for (const patch of body.lines) {
          if (!lineIds.has(patch.id)) continue;
          const nextCode =
            patch.finishedItemCode !== undefined ? patch.finishedItemCode?.trim() || null : undefined;
          const nextEa =
            patch.eaQty !== undefined
              ? patch.eaQty !== null && Number.isInteger(Number(patch.eaQty)) && Number(patch.eaQty) > 0
                ? Number(patch.eaQty)
                : null
              : undefined;
          await tx.customerOrderLine.update({
            where: { id: patch.id },
            data: {
              ...(nextCode !== undefined
                ? {
                    finishedItemCode: nextCode,
                    matched: Boolean(nextCode),
                    matchReason: nextCode ? `수동 지정 (${user})` : "미매칭",
                  }
                : {}),
              ...(nextEa !== undefined
                ? {
                    eaQty: nextEa,
                    needsQtyReview: patch.needsQtyReview ?? nextEa === null,
                    qtyWarning: nextEa !== null && !(patch.needsQtyReview ?? false) ? null : "EA 수량 확인 필요",
                  }
                : patch.needsQtyReview !== undefined
                  ? {
                      needsQtyReview: patch.needsQtyReview,
                      ...(patch.needsQtyReview === false ? { qtyWarning: null } : {}),
                    }
                  : {}),
            },
          });
        }
      }

      if (body.status === "CANCELLED") {
        await tx.customerOrder.update({
          where: { id },
          data: { status: "CANCELLED" },
        });
      }

      return tx.customerOrder.findUniqueOrThrow({
        where: { id },
        include: { lines: { orderBy: { lineNo: "asc" } } },
      });
    });

    return NextResponse.json(updated);
  } catch (e) {
    return toM7Response(e);
  }
}
