import {
  getM7,
  requireM7User,
  toM7Response,
} from "@/modules/m7/planning-app/infra/runtime";

// POST /api/m7/bom/upload (multipart: file) -> 검증 결과 및 초안 버전 생성
export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return Response.json(
      { code: "NO_FILE", message: "엑셀 파일을 첨부하세요" },
      { status: 400 }
    );
  }
  try {
    const r = await getM7().bom.upload({
      file: new Uint8Array(await file.arrayBuffer()),
      fileName: file.name,
      uploadedBy: user,
    });
    return Response.json(r);
  } catch (e) {
    return toM7Response(e);
  }
}
