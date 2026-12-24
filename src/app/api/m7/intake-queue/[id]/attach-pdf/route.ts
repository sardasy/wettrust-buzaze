import { NextResponse } from "next/server";
import { attachPdfToBoardQueueItem } from "@/modules/m7/order-intake/infra/collector-engine";
import { OrderIntakeError } from "@/modules/m7/order-intake/infra/service";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

const MAX_PDF_BYTES = 10 * 1024 * 1024;

function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id } = await context.params;
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ code: "INVALID_INPUT", message: "첨부할 PDF 파일을 선택하세요." }, { status: 400 });
    }
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      return NextResponse.json({ code: "INVALID_FILE_TYPE", message: "PDF(.pdf) 파일만 첨부할 수 있습니다." }, { status: 400 });
    }
    if (file.size === 0 || file.size > MAX_PDF_BYTES) {
      return NextResponse.json(
        { code: "INVALID_FILE_SIZE", message: "PDF 파일 크기는 1바이트 이상 10MB 이하여야 합니다." },
        { status: 413 }
      );
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!hasPdfMagicHeader(bytes)) {
      return NextResponse.json(
        { code: "INVALID_PDF", message: "유효한 PDF 파일 형식이 아닙니다(%PDF- 헤더 누락)." },
        { status: 400 }
      );
    }

    const result = await attachPdfToBoardQueueItem({
      queueItemId: id,
      fileName: file.name,
      bytes,
      actor: user,
    });

    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof OrderIntakeError) {
      return NextResponse.json({ code: e.code, message: e.message }, { status: e.status });
    }
    return toM7Response(e);
  }
}
