import { getM7, requireM7User, toM7Response, withM7Transaction } from "@/modules/m7/planning-app/infra/runtime";

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  try {
    const preview = await withM7Transaction((tx) => getM7({ tx }).bom.previewPendingApplications());
    return Response.json(preview, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return toM7Response(error);
  }
}

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  const body = await req.json().catch(() => null);
  if (typeof body?.token !== "string" || !/^[a-f0-9]{64}$/.test(body.token)) {
    return Response.json({ code: "BOM_PREVIEW_REQUIRED", message: "적용 전 대상과 검증 결과를 확인하세요." }, { status: 400 });
  }
  try {
    const result = await withM7Transaction((tx) => getM7({ tx }).bom.applyReviewedVersions(body.token, user));
    return Response.json(result);
  } catch (error) {
    return toM7Response(error);
  }
}
