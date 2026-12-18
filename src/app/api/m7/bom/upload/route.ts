import {
  getM7,
  requireM7User,
  toM7Response,
  withM7Transaction,
} from "@/modules/m7/planning-app/infra/runtime";

// POST /api/m7/bom/upload (multipart: file) -> 검증 통과 시 즉시 적용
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
    const bytes = new Uint8Array(await file.arrayBuffer());
    const r = await withM7Transaction((tx) => getM7({ tx }).bom.upload({
      file: bytes,
      fileName: file.name,
      uploadedBy: user,
      immediately: true,
    }));
    return Response.json(r);
  } catch (e) {
    return toM7Response(e);
  }
}


export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  const batchId = new URL(req.url).searchParams.get("batchId");
  if (!batchId) return Response.json({ code: "NO_BATCH", message: "업로드 배치를 지정하세요." }, { status: 400 });
  try {
    const bytes = await getM7().bom.issueReport(batchId);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="bom-validation.xlsx"',
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return toM7Response(error);
  }
}
