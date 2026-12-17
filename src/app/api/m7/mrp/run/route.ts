import {
  getM7,
  requireM7User,
  toM7Response,
} from "@/modules/m7/planning-app/infra/runtime";

// POST /api/m7/mrp/run -> 소요량 계산(MRP 네팅) 실행
export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  try {
    return Response.json(await getM7().planning.runMrp(user));
  } catch (e) {
    return toM7Response(e);
  }
}
