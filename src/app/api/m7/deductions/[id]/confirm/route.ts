import { NextResponse } from "next/server";
import { getM7, requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await ctx.params;
    await getM7().planning.confirmExport(id, user);
    return NextResponse.json({ id, confirmedBy: user, status: "CONFIRMED_IN_ECOUNT" });
  } catch (e) {
    return toM7Response(e);
  }
}
