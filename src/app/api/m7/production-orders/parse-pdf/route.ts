import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parsePoPdfBuffer } from "@/lib/po-pdf-parser";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "발주요청서 PDF 파일(file)을 업로드하세요." },
        { status: 400 }
      );
    }

    if (!file.name.toLowerCase().endsWith(".pdf")) {
      return NextResponse.json(
        { code: "INVALID_FILE_TYPE", message: "PDF(.pdf) 파일만 업로드할 수 있습니다." },
        { status: 400 }
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const items = await prisma.item.findMany({
      where: { ecountCode: { not: null }, isActive: true, kind: "FINISHED" },
      select: { ecountCode: true, name: true, spec: true, kind: true },
    });

    const catalog = items.map((i) => ({
      ecountCode: i.ecountCode!,
      name: i.name,
      spec: i.spec,
      kind: i.kind,
    }));

    const parsed = await parsePoPdfBuffer(bytes, catalog);

    // Also return active FINISHED items that have BOMs (or all FINISHED items) for fallback manual dropdown
    const bomVersions = await prisma.bomVersion.findMany({
      select: { finishedItemId: true },
      distinct: ["finishedItemId"],
    });
    const bomCodeSet = new Set(bomVersions.map((b) => b.finishedItemId));

    return NextResponse.json({
      fileName: file.name,
      ...parsed,
      lines: parsed.lines.map((l) => ({
        ...l,
        hasBom: l.finishedItemCode ? bomCodeSet.has(l.finishedItemCode) : false,
      })),
    });
  } catch (e) {
    return toM7Response(e);
  }
}
