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
      ecountOrderNo?: string | null;
      reason?: string | null;
      lines?: LinePatch[];
    };

    const editReason = body.reason?.trim() || null;

    return await prisma.$transaction(async (tx) => {
      // 전환과 같은 행을 잠근 뒤 상태를 읽어야, 전환이 끝난 주문을 고치지 않습니다(ADR-007).
      await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${id} FOR UPDATE`;
      const existing = await tx.customerOrder.findUnique({
        where: { id },
        include: { lines: true },
      });
      if (!existing) {
        return NextResponse.json({ code: "NOT_FOUND", message: "주문을 찾을 수 없습니다." }, { status: 404 });
      }

      // R-9: Allow updating ecountOrderNo even after CONVERTED, but block line/status mutations after CONVERTED
      const hasNonEcountMutation =
        (Array.isArray(body.lines) && body.lines.length > 0) || body.status === "CANCELLED";
      if (existing.status === "CONVERTED" && hasNonEcountMutation) {
        return NextResponse.json(
          { code: "ALREADY_CONVERTED", message: "이미 생산발주로 전환된 주문은 수정할 수 없습니다." },
          { status: 409 }
        );
      }

      const editLogs: Array<{
        customerOrderId: string;
        lineNo?: number;
        field: string;
        beforeValue: string | null;
        afterValue: string | null;
        reason: string | null;
        editedBy: string;
      }> = [];

      if (Array.isArray(body.lines) && body.lines.length > 0) {
        const lineById = new Map(existing.lines.map((l) => [l.id, l]));
        for (const patch of body.lines) {
          const prev = lineById.get(patch.id);
          if (!prev) continue;
          const nextCode =
            patch.finishedItemCode !== undefined ? patch.finishedItemCode?.trim() || null : undefined;
          const nextEa =
            patch.eaQty !== undefined
              ? patch.eaQty !== null && Number.isInteger(Number(patch.eaQty)) && Number(patch.eaQty) > 0
                ? Number(patch.eaQty)
                : null
              : undefined;

          if (nextCode !== undefined && nextCode !== prev.finishedItemCode) {
            editLogs.push({
              customerOrderId: id,
              lineNo: prev.lineNo,
              field: "finishedItemCode",
              beforeValue: prev.finishedItemCode,
              afterValue: nextCode,
              reason: editReason,
              editedBy: user,
            });
          }
          if (nextEa !== undefined && nextEa !== prev.eaQty) {
            editLogs.push({
              customerOrderId: id,
              lineNo: prev.lineNo,
              field: "eaQty",
              beforeValue: prev.eaQty !== null ? String(prev.eaQty) : null,
              afterValue: nextEa !== null ? String(nextEa) : null,
              reason: editReason,
              editedBy: user,
            });
          }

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

      const headerUpdates: { status?: "CANCELLED"; ecountOrderNo?: string | null } = {};
      if (body.status === "CANCELLED" && existing.status !== "CANCELLED") {
        headerUpdates.status = "CANCELLED";
        editLogs.push({
          customerOrderId: id,
          field: "status",
          beforeValue: existing.status,
          afterValue: "CANCELLED",
          reason: editReason,
          editedBy: user,
        });
      }
      if (body.ecountOrderNo !== undefined) {
        const nextEcountOrderNo = body.ecountOrderNo?.trim() || null;
        if (nextEcountOrderNo !== existing.ecountOrderNo) {
          headerUpdates.ecountOrderNo = nextEcountOrderNo;
          editLogs.push({
            customerOrderId: id,
            field: "ecountOrderNo",
            beforeValue: existing.ecountOrderNo,
            afterValue: nextEcountOrderNo,
            reason: editReason ?? "ECOUNT 주문서 번호 기록",
            editedBy: user,
          });
        }
      }

      // 품목만 바뀌어도 주문 행을 갱신해, 잠금을 기다리던 전환이 옛 품목을 읽지 못하게 합니다.
      if (Object.keys(headerUpdates).length > 0 || hasNonEcountMutation) {
        await tx.customerOrder.update({
          where: { id },
          data: { status: existing.status, ...headerUpdates },
        });
      }

      // R-4: Append immutable edit audit entries (parsedSnapshot is never modified)
      if (editLogs.length > 0) {
        await tx.customerOrderEditLog.createMany({ data: editLogs });
      }

      return NextResponse.json(await tx.customerOrder.findUniqueOrThrow({
        where: { id },
        include: {
          lines: { orderBy: { lineNo: "asc" } },
          editLogs: { orderBy: { editedAt: "desc" }, take: 50 },
        },
      }));
    });
  } catch (e) {
    return toM7Response(e);
  }
}
