import { NextResponse } from "next/server";
import { getM7, requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const activatedIds = await getM7().bom.runDailyActivation();
    return NextResponse.json({ activatedCount: activatedIds.length, activatedIds });
  } catch (e) {
    return toM7Response(e);
  }
}
