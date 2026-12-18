import { requireM7User } from "@/modules/m7/planning-app/infra/runtime";

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  return Response.json({
    code: "BOM_APPROVAL_RETIRED",
    message: "새 BOM은 업로드 시 적용됩니다. 기존 BOM은 일괄 적용 미리보기에서 검증한 뒤 적용하세요.",
  }, { status: 410 });
}
