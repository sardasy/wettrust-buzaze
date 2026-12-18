import {
  getM7,
  requireM7User,
  toM7Response,
  withM7Transaction,
} from "@/modules/m7/planning-app/infra/runtime";

// POST /api/m7/production-lines/[id]/confirm -> 소요량 스냅숏 고정 및 라인 확정
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  try {
    return Response.json(await withM7Transaction(async (tx) => {
      const { planning } = getM7({ tx });
      const snapshot = await planning.confirmLine(id, user);
      const mrp = await planning.runMrp(user);
      return { ...snapshot, mrpRunId: mrp.id };
    }));
  } catch (e) {
    return toM7Response(e);
  }
}
