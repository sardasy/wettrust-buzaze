import {
  getM7,
  requireM7User,
  toM7Response,
} from "@/modules/m7/planning-app/infra/runtime";

// POST /api/m7/bom/versions/[id]/approve { decision?: "APPROVE" | "REJECT" | "APPLY", comment? }
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as {
    decision?: "APPROVE" | "REJECT" | "APPLY";
    comment?: string;
  };
  const decision = body.decision ?? "APPROVE";
  try {
    const bom = getM7().bom;
    if (decision === "REJECT") {
      await bom.reject(id, user, body.comment?.trim() || "반려");
    } else if (decision === "APPLY") {
      await bom.applyNow(id, user);
    } else {
      await bom.approve(id, user, body.comment ?? null);
    }
    return Response.json({ ok: true, id, decision, actorId: user });
  } catch (e) {
    return toM7Response(e);
  }
}
