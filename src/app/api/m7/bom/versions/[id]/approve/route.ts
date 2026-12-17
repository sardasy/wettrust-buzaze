import {
  getM7,
  requireM7User,
  toM7Response,
} from "@/modules/m7/planning-app/infra/runtime";

// POST /api/m7/bom/versions/[id]/approve { comment? } -> 승인 (자기 승인 BLOCKED_SELF 차단)
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { comment?: string };
  try {
    return Response.json(await getM7().bom.approve(id, user, body.comment ?? null));
  } catch (e) {
    return toM7Response(e);
  }
}
