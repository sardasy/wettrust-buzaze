import { NextResponse } from "next/server";
import { ingestEmlBuffer } from "@/modules/m7/order-intake/infra/mail-collector";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

const MAX_EML_BYTES = 25 * 1024 * 1024; // 25MB (real ECOUNT emails with .xlsx attachments can be ~10MB)

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const form = await req.formData();
    const rawEntries = [...form.getAll("files"), ...form.getAll("file")];
    const files = rawEntries.filter((f): f is File => f instanceof File);

    if (files.length === 0) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "수집할 메일(.eml) 파일을 1개 이상 선택하세요." },
        { status: 400 }
      );
    }

    const results = [];
    for (const file of files) {
      if (!file.name.toLowerCase().endsWith(".eml")) {
        results.push({
          fileName: file.name,
          ok: false,
          error: ".eml 파일만 수집할 수 있습니다.",
        });
        continue;
      }
      if (file.size === 0 || file.size > MAX_EML_BYTES) {
        results.push({
          fileName: file.name,
          ok: false,
          error: `파일 크기가 허용 범위(1B~25MB)를 벗어났습니다 (${file.size} bytes).`,
        });
        continue;
      }

      const bytes = new Uint8Array(await file.arrayBuffer());
      const ingested = await ingestEmlBuffer({
        rawBytes: bytes,
        fileName: file.name,
        actor: user,
      });
      results.push({
        fileName: file.name,
        ok: true,
        ...ingested,
      });
    }

    return NextResponse.json({ count: results.length, results }, { status: 201 });
  } catch (e) {
    return toM7Response(e);
  }
}
