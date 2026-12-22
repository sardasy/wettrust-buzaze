import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

const VALID_TYPES = new Set(["COA", "INSPECTION_REPORT", "STABILITY", "OTHER"]);

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id: lotId } = await context.params;
    const lot = await prisma.lot.findUnique({ where: { id: lotId } });
    if (!lot) {
      return NextResponse.json(
        { code: "LOT_NOT_FOUND", message: "LOT를 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const contentType = req.headers.get("content-type") ?? "";
    let fileName = "";
    let fileSha256 = "";
    let fileSize = 0;
    let evidenceType: "COA" | "INSPECTION_REPORT" | "STABILITY" | "OTHER" = "COA";
    let note: string | null = null;

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      const rawType = String(form.get("evidenceType") ?? "COA").trim().toUpperCase();
      if (VALID_TYPES.has(rawType)) {
        evidenceType = rawType as typeof evidenceType;
      }
      note = String(form.get("note") ?? "").trim() || null;

      if (!(file instanceof File) || file.size === 0) {
        return NextResponse.json(
          { code: "FILE_REQUIRED", message: "증빙 파일(COA·성적서 등)을 첨부하세요." },
          { status: 400 }
        );
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      fileName = file.name.trim();
      fileSize = bytes.byteLength;
      fileSha256 = createHash("sha256").update(bytes).digest("hex");
    } else {
      const body = (await req.json()) as {
        fileName?: string;
        contentBase64?: string;
        contentText?: string;
        evidenceType?: string;
        note?: string | null;
      };
      fileName = (body.fileName ?? "").trim();
      const rawType = (body.evidenceType ?? "COA").trim().toUpperCase();
      if (VALID_TYPES.has(rawType)) {
        evidenceType = rawType as typeof evidenceType;
      }
      note = body.note?.trim() || null;
      if (!fileName) {
        return NextResponse.json(
          { code: "FILE_REQUIRED", message: "증빙 파일명을 입력하세요." },
          { status: 400 }
        );
      }
      const buf = body.contentBase64
        ? Buffer.from(body.contentBase64, "base64")
        : Buffer.from(body.contentText ?? fileName, "utf8");
      fileSize = buf.byteLength;
      fileSha256 = createHash("sha256").update(buf).digest("hex");
    }

    const created = await prisma.lotEvidence.create({
      data: {
        lotId,
        evidenceType,
        fileName,
        fileSha256,
        fileSize,
        note,
        uploadedBy: user,
      },
    });

    return NextResponse.json(
      {
        evidence: {
          ...created,
          uploadedAt: created.uploadedAt.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
