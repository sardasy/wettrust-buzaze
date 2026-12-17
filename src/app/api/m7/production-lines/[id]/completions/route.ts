import {
  getM7,
  requireM7User,
  toM7Response,
} from "@/modules/m7/planning-app/infra/runtime";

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
    return Response.json(r, { status: r.duplicate ? 200 : 201 });
  } catch (e) {
    return toM7Response(e);
  }
}
