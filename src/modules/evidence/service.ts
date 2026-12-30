import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { EvidenceDocKind } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { EvidenceValidationError, validateEvidenceBytes } from "./validator";

export class EvidenceError extends Error {
  constructor(
    public readonly code:
      | "PERIOD_LOCKED"
      | "DUPLICATE_EVIDENCE"
      | "VENDOR_NOT_FOUND"
      | "EVIDENCE_NOT_FOUND"
      | "EVIDENCE_IN_USE"
      | "STORAGE_IMMUTABLE_CONFLICT",
    message: string,
    public readonly status: number = 409
  ) {
    super(message);
    this.name = "EvidenceError";
  }
}

function getStorageRoot(): string {
  const custom = process.env.EVIDENCE_STORAGE_DIR?.trim();
  return custom ? path.resolve(custom) : path.resolve(process.cwd(), ".storage", "evidence");
}

function extensionForMime(mimeType: string): string {
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType === "image/png") return "png";
  return "jpg";
}

async function assertMonthUnlocked(
  yearMonth: string,
  db: Pick<typeof prisma, "closingPeriod"> = prisma
) {
  const period = await db.closingPeriod.findUnique({
    where: { yearMonth },
    select: { status: true },
  });
  if (period && (period.status === "CLOSED" || period.status === "APPROVED")) {
    throw new EvidenceError(
      "PERIOD_LOCKED",
      `확정된 마감월(${yearMonth})에는 증빙을 추가하거나 변경할 수 없습니다.`,
      409
    );
  }
}

export async function storeClosingEvidence(params: {
  vendorId: string;
  yearMonth: string;
  kind: EvidenceDocKind;
  originalFileName: string;
  bytes: Buffer | Uint8Array;
  sortOrder?: number;
  uploadedBy: string;
}) {
  const buf = Buffer.isBuffer(params.bytes) ? params.bytes : Buffer.from(params.bytes);
  const validated = validateEvidenceBytes(buf);
  const sha256 = createHash("sha256").update(buf).digest("hex");

  await assertMonthUnlocked(params.yearMonth);

  const vendor = await prisma.vendor.findUnique({
    where: { id: params.vendorId },
    select: { id: true, name: true },
  });
  if (!vendor) {
    throw new EvidenceError("VENDOR_NOT_FOUND", "협력업체를 찾을 수 없습니다.", 404);
  }

  const dup = await prisma.closingEvidence.findUnique({
    where: {
      vendorId_yearMonth_sha256: {
        vendorId: params.vendorId,
        yearMonth: params.yearMonth,
        sha256,
      },
    },
  });
  if (dup) {
    throw new EvidenceError(
      "DUPLICATE_EVIDENCE",
      `동일한 내용(SHA-256)의 증빙 파일이 이미 ${params.yearMonth} ${vendor.name}에 등록되어 있습니다.`,
      409
    );
  }

  const ext = extensionForMime(validated.mimeType);
  const safeYm = params.yearMonth.replace(/[^0-9-]/g, "");
  const safeVendor = params.vendorId.replace(/[^a-zA-Z0-9_-]/g, "");
  const storageKey = `${safeYm}/${safeVendor}/${sha256}.${ext}`;
  const fullPath = path.join(getStorageRoot(), ...storageKey.split("/"));

  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  try {
    // 조각 2 #1: 원본은 절대 덮어쓰거나 고칠 수 없다 (wx = 존재 시 EEXIST 실패)
    await fs.writeFile(fullPath, buf, { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      // Verify existing immutable bytes have identical SHA-256; never overwrite!
      const existingBytes = await fs.readFile(fullPath);
      const existingSha = createHash("sha256").update(existingBytes).digest("hex");
      if (existingSha !== sha256) {
        throw new EvidenceError(
          "STORAGE_IMMUTABLE_CONFLICT",
          "저장소 원본 불변성 검증 충돌이 발생했습니다.",
          409
        );
      }
    } else {
      throw err;
    }
  }

  return prisma.$transaction(async (tx) => {
    await assertMonthUnlocked(params.yearMonth, tx);

    const existingCount = await tx.closingEvidence.count({
      where: { vendorId: params.vendorId, yearMonth: params.yearMonth },
    });

    try {
      return await tx.closingEvidence.create({
        data: {
          vendorId: params.vendorId,
          yearMonth: params.yearMonth,
          kind: params.kind,
          sortOrder: params.sortOrder ?? existingCount + 1,
          originalFileName: params.originalFileName,
          mimeType: validated.mimeType,
          byteSize: buf.length,
          pageCount: validated.pageCount,
          sha256,
          storageKey,
          uploadedBy: params.uploadedBy,
        },
      });
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code?: string }).code === "P2002"
      ) {
        throw new EvidenceError(
          "DUPLICATE_EVIDENCE",
          `동일한 증빙 파일이 이미 등록되어 있습니다.`,
          409
        );
      }
      throw err;
    }
  });
}

export async function listClosingEvidences(params: {
  yearMonth: string;
  vendorId?: string;
}) {
  return prisma.closingEvidence.findMany({
    where: {
      yearMonth: params.yearMonth,
      ...(params.vendorId ? { vendorId: params.vendorId } : {}),
    },
    orderBy: [{ vendorId: "asc" }, { sortOrder: "asc" }, { uploadedAt: "asc" }],
  });
}

export async function updateClosingEvidenceKind(params: {
  evidenceId: string;
  kind: EvidenceDocKind;
}) {
  return prisma.$transaction(async (tx) => {
    const ev = await tx.closingEvidence.findUnique({
      where: { id: params.evidenceId },
    });
    if (!ev) {
      throw new EvidenceError("EVIDENCE_NOT_FOUND", "증빙 파일을 찾을 수 없습니다.", 404);
    }
    await assertMonthUnlocked(ev.yearMonth, tx);

    const linkedInvoice = await tx.billingRequestInvoice.findFirst({
      where: { evidenceId: ev.id },
      select: { id: true, approvalNo: true },
    });
    if (linkedInvoice && params.kind !== "TAX_INVOICE") {
      throw new EvidenceError(
        "EVIDENCE_IN_USE",
        `이미 세금계산서(${linkedInvoice.approvalNo}) 확인에 연결된 증빙은 종류를 변경할 수 없습니다.`,
        409
      );
    }

    return tx.closingEvidence.update({
      where: { id: ev.id },
      data: { kind: params.kind },
    });
  });
}

export async function deleteClosingEvidence(params: { evidenceId: string }) {
  return prisma.$transaction(async (tx) => {
    const ev = await tx.closingEvidence.findUnique({
      where: { id: params.evidenceId },
    });
    if (!ev) {
      throw new EvidenceError("EVIDENCE_NOT_FOUND", "증빙 파일을 찾을 수 없습니다.", 404);
    }
    await assertMonthUnlocked(ev.yearMonth, tx);

    const linkedInvoice = await tx.billingRequestInvoice.findFirst({
      where: { evidenceId: ev.id },
      select: { id: true, approvalNo: true },
    });
    if (linkedInvoice) {
      throw new EvidenceError(
        "EVIDENCE_IN_USE",
        `이미 세금계산서(${linkedInvoice.approvalNo}) 확인에 연결된 증빙은 삭제할 수 없습니다.`,
        409
      );
    }

    await tx.closingEvidence.delete({ where: { id: ev.id } });
    return { deleted: true, id: ev.id };
  });
}

export async function readClosingEvidenceBytes(evidenceId: string): Promise<{
  evidence: NonNullable<Awaited<ReturnType<typeof prisma.closingEvidence.findUnique>>>;
  bytes: Buffer;
}> {
  const evidence = await prisma.closingEvidence.findUnique({
    where: { id: evidenceId },
  });
  if (!evidence) {
    throw new EvidenceError("EVIDENCE_NOT_FOUND", "증빙 파일을 찾을 수 없습니다.", 404);
  }
  const fullPath = path.join(getStorageRoot(), ...evidence.storageKey.split("/"));
  const bytes = await fs.readFile(fullPath);
  const actualSha = createHash("sha256").update(bytes).digest("hex");
  if (actualSha !== evidence.sha256) {
    throw new EvidenceError(
      "STORAGE_IMMUTABLE_CONFLICT",
      "보관된 증빙 파일의 해시가 원본 기록과 일치하지 않습니다.",
      409
    );
  }
  return { evidence, bytes };
}

export { EvidenceValidationError };
