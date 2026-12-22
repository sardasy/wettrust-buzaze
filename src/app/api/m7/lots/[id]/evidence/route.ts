import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

const VALID_TYPES = new Set(["COA", "INSPECTION_REPORT", "STABILITY", "OTHER"]);

/**
 * P1-4: 증빙은 원본 파일 바이너리 또는 NAS 경로(storagePath) 중 하나 이상이 필수다.
 */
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
    let storagePath: string | null = null;
    let fileContentBase64: string | null = null;
    let evidenceType: "COA" | "INSPECTION_REPORT" | "STABILITY" | "OTHER" = "COA";
    let note: string | null = null;

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      const rawType = String(form.get("evidenceType") ?? "COA").trim().toUpperCase();
      if (VALID_TYPES.has(rawType)) {
        evidenceType = rawType as typeof evidenceType;
      }
      storagePath = String(form.get("storagePath") ?? form.get("nasPath") ?? "").trim() || null;
      note = String(form.get("note") ?? "").trim() || null;

      if (file instanceof File && file.size > 0) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        fileName = file.name.trim();
        fileSize = bytes.byteLength;
        fileSha256 = createHash("sha256").update(bytes).digest("hex");
        fileContentBase64 = Buffer.from(bytes).toString("base64");
      } else if (storagePath) {
        fileName = String(form.get("fileName") ?? storagePath.split(/[\\/]/).pop() ?? "").trim();
        fileSha256 = createHash("sha256").update(`NAS:${storagePath}`).digest("hex");
      } else {
        return NextResponse.json(
          {
            code: "EVIDENCE_SOURCE_REQUIRED",
            message: "증빙 원본 파일 첨부 또는 NAS 경로(storagePath)가 필수입니다.",
          },
          { status: 400 }
        );
      }
    } else {
      const body = (await req.json()) as {
        fileName?: string;
        contentBase64?: string;
        storagePath?: string;
        nasPath?: string;
        evidenceType?: string;
        note?: string | null;
      };
      const rawType = (body.evidenceType ?? "COA").trim().toUpperCase();
      if (VALID_TYPES.has(rawType)) {
        evidenceType = rawType as typeof evidenceType;
      }
      storagePath = (body.storagePath ?? body.nasPath ?? "").trim() || null;
      note = body.note?.trim() || null;
      const b64 = (body.contentBase64 ?? "").trim();

      if (!b64 && !storagePath) {
        return NextResponse.json(
          {
            code: "EVIDENCE_SOURCE_REQUIRED",
            message: "증빙 원본 파일(contentBase64) 또는 NAS 경로(storagePath) 중 하나는 필수입니다.",
          },
          { status: 400 }
        );
      }

      fileName =
        (body.fileName ?? "").trim() ||
        (storagePath ? storagePath.split(/[\\/]/).pop() ?? "" : "");
      if (!fileName) {
        return NextResponse.json(
          { code: "FILE_REQUIRED", message: "증빙 파일명을 입력하세요." },
          { status: 400 }
        );
      }

      if (b64) {
        const buf = Buffer.from(b64, "base64");
        if (buf.byteLength === 0) {
          return NextResponse.json(
            { code: "EVIDENCE_SOURCE_REQUIRED", message: "증빙 원본 파일 내용이 비어 있습니다." },
            { status: 400 }
          );
        }
        fileSize = buf.byteLength;
        fileSha256 = createHash("sha256").update(buf).digest("hex");
        fileContentBase64 = b64;
      } else {
        fileSha256 = createHash("sha256").update(`NAS:${storagePath}`).digest("hex");
      }
    }

    const created = await prisma.lotEvidence.create({
      data: {
        lotId,
        evidenceType,
        fileName,
        fileSha256,
        fileSize,
        storagePath,
        fileContentBase64,
        note,
        uploadedBy: user,
      },
    });

    return NextResponse.json(
      {
        evidence: {
          id: created.id,
          lotId: created.lotId,
          evidenceType: created.evidenceType,
          fileName: created.fileName,
          fileSha256: created.fileSha256,
          fileSize: created.fileSize,
          storagePath: created.storagePath,
          hasBinary: Boolean(created.fileContentBase64),
          note: created.note,
          uploadedBy: created.uploadedBy,
          uploadedAt: created.uploadedAt.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
