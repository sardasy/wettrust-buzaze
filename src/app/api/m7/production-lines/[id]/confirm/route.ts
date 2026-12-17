import {
  getM7,
  requireM7User,
  toM7Response,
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
    return Response.json(await getM7().planning.confirmLine(id, user));
  } catch (e) {
    return toM7Response(e);
  }
}
