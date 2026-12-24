import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parsePoPdfBuffer } from "@/lib/po-pdf-parser";
import { storeIntakeDocument } from "@/modules/m7/order-intake/infra/service";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB

function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  // "%PDF-" = [0x25, 0x50, 0x44, 0x46, 0x2d]
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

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

    if (file.size === 0 || file.size > MAX_PDF_BYTES) {
      return NextResponse.json(
        {
          code: "INVALID_FILE_SIZE",
          message: "PDF 파일 크기는 1바이트 이상 10MB 이하여야 합니다.",
        },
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

    // P-1 / R-7: Persist original PDF bytes in DB document store and issue documentId
    const storedDoc = await storeIntakeDocument({
      fileName: file.name,
      bytes,
      uploadedBy: user,
    });
    const fileSha256 = storedDoc.sha256;
    const existingBySha = await prisma.customerOrder.findUnique({
      where: { fileSha256 },
      select: { id: true, orderNo: true, customerName: true, status: true },
    });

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

    let parsed;
    try {
      parsed = await parsePoPdfBuffer(bytes, catalog);
    } catch {
      return NextResponse.json(
        { code: "INVALID_PDF", message: "PDF 문서를 해석할 수 없습니다. 손상되었거나 암호화된 PDF인지 확인하세요." },
        { status: 400 }
      );
    }

    // Distinguish EFFECTIVE BOM vs pending (DRAFT/APPROVED) BOM vs NONE (ignore REJECTED/DISCARDED/SUPERSEDED)
    const activeBomVersions = await prisma.bomVersion.findMany({
      where: { status: { in: ["EFFECTIVE", "APPROVED", "DRAFT"] } },
      select: { finishedItemId: true, status: true },
    });
    const bomStatusByCode = new Map<string, "EFFECTIVE" | "PENDING">();
    for (const bv of activeBomVersions) {
      if (bv.status === "EFFECTIVE") {
        bomStatusByCode.set(bv.finishedItemId, "EFFECTIVE");
      } else if (!bomStatusByCode.has(bv.finishedItemId)) {
        bomStatusByCode.set(bv.finishedItemId, "PENDING");
      }
    }

    // P-3: Also check if a ProductionOrder already exists with the same orderNo
    const existingProductionOrder = parsed.orderNo
      ? await prisma.productionOrder.findFirst({
          where: { orderNo: { equals: parsed.orderNo.trim(), mode: "insensitive" } },
          select: { id: true, orderNo: true, orderedOn: true },
        })
      : null;

    return NextResponse.json({
      documentId: storedDoc.id,
      fileName: file.name,
      fileSha256,
      duplicateOrder: existingBySha,
      existingProductionOrder: existingProductionOrder
        ? {
            id: existingProductionOrder.id,
            orderNo: existingProductionOrder.orderNo,
            orderedOn: existingProductionOrder.orderedOn.toISOString().slice(0, 10),
          }
        : null,
      ...parsed,
      lines: parsed.lines.map((l) => {
        const bomStatus = l.finishedItemCode ? (bomStatusByCode.get(l.finishedItemCode) ?? "NONE") : "NONE";
        return {
          ...l,
          bomStatus,
          hasBom: bomStatus === "EFFECTIVE",
        };
      }),
    });
  } catch (e) {
    return toM7Response(e);
  }
}
