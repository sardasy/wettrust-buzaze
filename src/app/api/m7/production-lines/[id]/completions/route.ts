import { prisma } from "@/lib/prisma";
import {
  getM7,
  requireM7User,
  toM7Response,
} from "@/modules/m7/planning-app/infra/runtime";
import { upsertLotFromActivity } from "@/modules/m7/release/infra/service";

// POST /api/m7/production-lines/[id]/completions -> 완료 기록 및 사급재고 차감 전기
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  const b = (await req.json()) as {
    qty?: number;
    cartons?: number;
    completedOn: string;
    sourceKey: string;
    lotNo?: string;
    reversalOfId?: string;
  };
  try {
    const r = await getM7().planning.registerCompletion(
      id,
      {
        qty: b.qty ?? 0,
        completedOn: b.completedOn,
        sourceKey: b.sourceKey,
        lotNo: b.lotNo ?? null,
        reversalOfId: b.reversalOfId ?? null,
        enteredBy: user,
      },
      b.cartons !== undefined ? { cartons: b.cartons } : undefined
    );

    // M-3: 생산완료에 LOT가 있으면 Lot 마스터에 누적 수량 반영 및 앞자리 0 경고 반환
    let lotWarning: string | null = null;
    if (!r.duplicate && b.lotNo?.trim()) {
      const poLine = await prisma.productionOrderLine.findUnique({
        where: { id },
        include: {
          order: { include: { manufacturer: { select: { code: true } } } },
        },
      });
      if (poLine) {
        const addedQty = Math.max(0, Number(r.completion?.qty ?? b.qty ?? 0));
        const lotRes = await upsertLotFromActivity(prisma, {
          manufacturerCode: poLine.order.manufacturer.code,
          itemCode: poLine.finishedItemId,
          rawLotNo: b.lotNo.trim(),
          addCompletedQty: addedQty,
          actor: user,
        });
        if (lotRes.leadingZeroConflictWith) {
          lotWarning = `앞자리 0만 다른 유사 LOT(${lotRes.leadingZeroConflictWith})가 존재합니다. 별개 LOT로 유지됩니다.`;
        }
      }
    }

    return Response.json(
      { ...r, ...(lotWarning ? { lotWarning } : {}) },
      { status: r.duplicate ? 200 : 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
