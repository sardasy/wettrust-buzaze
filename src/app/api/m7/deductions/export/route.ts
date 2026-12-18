import type { ExportBatch } from "@/modules/m7/consumption";
import {
  getM7,
  requireM7User,
  toM7Response,
} from "@/modules/m7/planning-app/infra/runtime";

// POST /api/m7/deductions/export -> ECOUNT 재고조정용 차감 엑셀 다운로드
export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  try {
    const batch = await getM7().planning.exportDeductions(user);
    if (!batch) return new Response(null, { status: 204 });
    return download(batch);
  } catch (e) {
    return toM7Response(e);
  }
}

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  try {
    const id = new URL(req.url).searchParams.get("batchId");
    if (!id) return Response.json({ message: "차감 배치 ID를 지정하세요." }, { status: 400 });
    return download(await getM7().planning.downloadExport(id));
  } catch (e) {
    return toM7Response(e);
  }
}

function download(batch: ExportBatch) {
  return new Response(new Uint8Array(batch.file), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="ecount-deduction-${batch.id}.xlsx"`,
      "x-m7-export-batch": batch.id,
      "cache-control": "private, no-store",
    },
  });
}
