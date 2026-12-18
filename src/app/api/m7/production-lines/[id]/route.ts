import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

// DELETE /api/m7/production-lines/[id] -> 초안(DRAFT) 라인 삭제. 라인이 모두 지워진 발주는 함께 삭제합니다.
// 확정 스냅숏·생산완료가 있는 라인은 지울 수 없습니다(이력 보존).
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  try {
    const result = await prisma.$transaction(async (tx) => {
      const line = await tx.productionOrderLine.findUnique({
        where: { id },
        include: {
          order: { select: { id: true, orderNo: true } },
          _count: { select: { snapshots: true, completions: true } },
        },
      });
      if (!line) {
        return { status: 404 as const, body: { code: "NOT_FOUND", message: "생산발주 라인이 없습니다." } };
      }
      if (line.status !== "DRAFT" || line._count.snapshots > 0 || line._count.completions > 0) {
        return {
          status: 409 as const,
          body: {
            code: "NOT_DELETABLE",
            message: "초안(DRAFT) 상태이고 확정 스냅숏·생산완료가 없는 라인만 삭제할 수 있습니다.",
          },
        };
      }

      await tx.productionOrderLine.delete({ where: { id } });
      const remaining = await tx.productionOrderLine.count({ where: { orderId: line.orderId } });
      if (remaining === 0) {
        await tx.productionOrder.delete({ where: { id: line.orderId } });
      }
      return {
        status: 200 as const,
        body: { deletedLineId: id, orderNo: line.order.orderNo, orderDeleted: remaining === 0, deletedBy: user },
      };
    });
    return Response.json(result.body, { status: result.status });
  } catch (e) {
    return toM7Response(e);
  }
}
