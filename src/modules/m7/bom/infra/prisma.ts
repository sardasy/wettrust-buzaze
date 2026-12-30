import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { ApprovalRecord, ApproverAssignment } from "../../approval";
import type { Cell } from "../../excel-io";
import { dec } from "../../shared/decimal";
import type {
  BatchRecord,
  BomLineRecord,
  BomRepository,
  BomVersionRecord,
  FileStore,
  SaveUploadInput,
} from "../ports";
import type { ApprovalPort } from "../service";
import { BomError, BomService } from "../service";
import type { ItemCatalog } from "../../item-master";
import type { PackagingStage } from "../template";
import type { Issue } from "../validate";
import type { BomVersionHead, BomVersionStatus } from "../versioning";

function toDateOnlyUtc(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

function fromDateOnlyUtc(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

function mapVersionRow(v: {
  id: string;
  finishedItemId: string;
  versionNo: number;
  status: string;
  baseQty: number;
  effectiveFrom: Date | null;
  contentHash: string;
  sourceDoc: string;
  batchId: string;
  createdBy: string;
  createdAt: Date;
  decidedAt: Date | null;
  effectiveAt: Date | null;
  supersededAt: Date | null;
  lines: {
    lineNo: string;
    stage: string;
    materialItemId: string;
    qtyPerBase: unknown;
    unit: string;
    lossRatePct: unknown;
    note: string | null;
    sourceRef: string | null;
  }[];
}): BomVersionRecord {
  return {
    id: v.id,
    finishedItemCode: v.finishedItemId,
    versionNo: v.versionNo,
    status: v.status as BomVersionStatus,
    baseQty: v.baseQty,
    effectiveFrom: fromDateOnlyUtc(v.effectiveFrom),
    contentHash: v.contentHash,
    sourceDoc: v.sourceDoc,
    batchId: v.batchId,
    createdBy: v.createdBy,
    createdAt: v.createdAt,
    decidedAt: v.decidedAt,
    effectiveAt: v.effectiveAt,
    supersededAt: v.supersededAt,
    lines: v.lines.map(
      (l): BomLineRecord => ({
        lineNo: l.lineNo,
        stage: l.stage as PackagingStage,
        materialItemCode: l.materialItemId,
        qtyPerBase: dec(String(l.qtyPerBase)),
        unit: l.unit,
        lossRatePct: dec(String(l.lossRatePct)),
        note: l.note,
        sourceRef: l.sourceRef,
      })
    ),
  };
}

export class PrismaBomRepository implements BomRepository {
  constructor(private readonly tx?: Prisma.TransactionClient) {}

  private get db() { return this.tx ?? prisma; }

  private atomic<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.tx ? operation(this.tx) : prisma.$transaction(operation);
  }

  async findBatchBySha(sha: string): Promise<BatchRecord | null> {
    const b = await this.db.bomUploadBatch.findUnique({ where: { fileSha256: sha } });
    if (!b) return null;
    return {
      id: b.id,
      fileName: b.fileName,
      fileSha256: b.fileSha256,
      fileBlobKey: b.fileBlobKey,
      templateVersion: b.templateVersion,
      status: b.status,
      uploadedBy: b.uploadedBy,
      uploadedAt: b.uploadedAt,
      header: Array.isArray(b.header) ? (b.header as string[]) : [],
    };
  }

  async getBatch(id: string) {
    const b = await this.db.bomUploadBatch.findUnique({
      where: { id },
      include: {
        rows: { orderBy: { rowNumber: "asc" } },
        issues: { orderBy: [{ rowNumber: "asc" }, { id: "asc" }] },
        versions: { select: { id: true } },
      },
    });
    if (!b) return null;
    return {
      batch: {
        id: b.id,
        fileName: b.fileName,
        fileSha256: b.fileSha256,
        fileBlobKey: b.fileBlobKey,
        templateVersion: b.templateVersion,
        status: b.status,
        uploadedBy: b.uploadedBy,
        uploadedAt: b.uploadedAt,
        header: Array.isArray(b.header) ? (b.header as string[]) : [],
      },
      rows: b.rows.map((r) => ({
        rowNumber: r.rowNumber,
        raw: Array.isArray(r.raw) ? (r.raw as Cell[]) : [],
      })),
      issues: b.issues.map(
        (i): Issue => ({
          rowNumber: i.rowNumber ?? undefined,
          fgKey: i.fgKey ?? undefined,
          ruleCode: i.ruleCode,
          severity: i.severity,
          message: i.message,
        })
      ),
      versionIds: b.versions.map((v) => v.id),
    };
  }

  async saveUpload(input: SaveUploadInput): Promise<void> {
    await this.atomic(async (tx) => {
      if (input.replaceRejectedBatchId) {
        const old = await tx.bomUploadBatch.findUnique({
          where: { id: input.replaceRejectedBatchId },
          select: { id: true, status: true },
        });
        if (old && old.status === "REJECTED") {
          await tx.bomValidationIssue.deleteMany({ where: { batchId: old.id } });
          await tx.bomStagingRow.deleteMany({ where: { batchId: old.id } });
          await tx.bomUploadBatch.delete({ where: { id: old.id } });
        }
      }
      if (input.discardVersionIds.length > 0) {
        await tx.bomVersion.updateMany({
          where: { id: { in: input.discardVersionIds }, status: { in: input.applications?.length ? ["DRAFT", "APPROVED"] : ["DRAFT"] } },
          data: { status: "DISCARDED" },
        });
      }

      await tx.bomUploadBatch.create({
        data: {
          id: input.batch.id,
          fileName: input.batch.fileName,
          fileSha256: input.batch.fileSha256,
          fileBlobKey: input.batch.fileBlobKey,
          templateVersion: input.batch.templateVersion,
          status: input.batch.status,
          header: input.batch.header as unknown as Prisma.InputJsonValue,
          uploadedBy: input.batch.uploadedBy,
          uploadedAt: input.batch.uploadedAt,
          rows: {
            create: input.stagingRows.map((r) => ({
              sheet: r.sheet,
              rowNumber: r.rowNumber,
              raw: r.raw as unknown as Prisma.InputJsonValue,
              fgCode: r.fgCode,
              fgName: r.fgName,
              lineNo: r.lineNo,
              stage: r.stage,
              materialCode: r.materialCode,
              qty: r.qty ? r.qty.toString() : null,
              unit: r.unit,
            })),
          },
          issues: {
            create: input.issues.map((i) => ({
              rowNumber: i.rowNumber ?? null,
              fgKey: i.fgKey ?? null,
              ruleCode: i.ruleCode,
              severity: i.severity,
              message: i.message,
            })),
          },
        },
      });

      for (const v of input.newVersions) {
        await tx.bomVersion.create({
          data: {
            id: v.id,
            finishedItemId: v.finishedItemCode,
            versionNo: v.versionNo,
            status: v.status,
            baseQty: v.baseQty,
            effectiveFrom: v.effectiveFrom ? toDateOnlyUtc(v.effectiveFrom) : null,
            contentHash: v.contentHash,
            sourceDoc: v.sourceDoc,
            batchId: v.batchId,
            createdBy: v.createdBy,
            createdAt: v.createdAt,
            decidedAt: v.decidedAt,
            effectiveAt: v.effectiveAt,
            supersededAt: v.supersededAt,
            lines: {
              create: v.lines.map((l) => ({
                lineNo: l.lineNo,
                stage: l.stage,
                materialItemId: l.materialItemCode,
                qtyPerBase: l.qtyPerBase.toString(),
                unit: l.unit,
                lossRatePct: l.lossRatePct.toString(),
                note: l.note,
                sourceRef: l.sourceRef,
              })),
            },
          },
        });
      }
      if (input.applications?.length) await this.publishOn(tx, input.applications);
    });
  }

  async listVersionHeads(fgCodes: string[]): Promise<Map<string, BomVersionHead[]>> {
    const map = new Map<string, BomVersionHead[]>();
    if (fgCodes.length === 0) return map;
    const rows = await this.db.bomVersion.findMany({
      where: { finishedItemId: { in: fgCodes } },
      orderBy: { versionNo: "asc" },
    });
    for (const r of rows) {
      const head: BomVersionHead = {
        id: r.id,
        finishedItemCode: r.finishedItemId,
        versionNo: r.versionNo,
        status: r.status,
        contentHash: r.contentHash,
        effectiveFrom: fromDateOnlyUtc(r.effectiveFrom),
        createdBy: r.createdBy,
      };
      const arr = map.get(r.finishedItemId) ?? [];
      arr.push(head);
      map.set(r.finishedItemId, arr);
    }
    return map;
  }

  async getVersion(id: string): Promise<BomVersionRecord | null> {
    const v = await this.db.bomVersion.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNo: "asc" } } },
    });
    return v ? mapVersionRow(v) : null;
  }

  async setStatus(
    id: string,
    from: BomVersionStatus,
    to: BomVersionStatus,
    at: Date
  ): Promise<void> {
    const updated = await this.db.bomVersion.updateMany({
      where: { id, status: from },
      data: {
        status: to,
        ...(to === "APPROVED" || to === "REJECTED" ? { decidedAt: at } : {}),
      },
    });
    if (updated.count !== 1) {
      throw new Error(`version ${id} is not ${from}`);
    }
  }

  async activate(id: string, at: Date): Promise<void> {
    await this.atomic(async (tx) => {
      const target = await tx.bomVersion.findUnique({ where: { id } });
      if (!target || target.status !== "APPROVED") {
        throw new Error(`version ${id} is not APPROVED`);
      }

      await tx.bomVersion.updateMany({
        where: { finishedItemId: target.finishedItemId, status: "EFFECTIVE" },
        data: { status: "SUPERSEDED", supersededAt: at },
      });

      await tx.bomVersion.update({
        where: { id: target.id },
        data: { status: "EFFECTIVE", effectiveAt: at },
      });
    });
  }

  async listApproved(): Promise<BomVersionRecord[]> {
    const rows = await this.db.bomVersion.findMany({
      where: { status: "APPROVED" },
      include: { lines: { orderBy: { lineNo: "asc" } } },
      orderBy: { versionNo: "asc" },
    });
    return rows.map(mapVersionRow);
  }

  async listPending(): Promise<BomVersionRecord[]> {
    const rows = await this.db.bomVersion.findMany({
      where: { status: { in: ["DRAFT", "APPROVED"] } },
      include: { lines: { orderBy: { lineNo: "asc" } } },
      orderBy: [{ finishedItemId: "asc" }, { versionNo: "asc" }],
    });
    return rows.map(mapVersionRow);
  }

  async publish(records: ApprovalRecord[]): Promise<void> {
    await this.atomic((tx) => this.publishOn(tx, records));
  }

  private async publishOn(tx: Prisma.TransactionClient, records: ApprovalRecord[]) {
    for (const record of records) {
      const target = await tx.bomVersion.findUniqueOrThrow({ where: { id: record.subjectId } });
      if (target.status !== "DRAFT" && target.status !== "APPROVED") {
        throw new BomError("STALE_BOM_PREVIEW", "BOM 버전 상태가 바뀌었습니다. 다시 미리보세요.");
      }
      await tx.bomVersion.updateMany({
        where: { finishedItemId: target.finishedItemId, status: "EFFECTIVE" },
        data: { status: "SUPERSEDED", supersededAt: record.decidedAt },
      });
      await tx.bomVersion.update({
        where: { id: target.id, status: target.status },
        data: { status: "EFFECTIVE", effectiveAt: record.decidedAt, decidedAt: target.decidedAt ?? record.decidedAt },
      });
    }
    await tx.approvalRecord.createMany({ data: records });
  }

  async findEffectiveAt(fgCode: string, at: Date): Promise<BomVersionRecord | null> {
    const row = await this.db.bomVersion.findFirst({
      where: {
        finishedItemId: fgCode,
        effectiveAt: { lte: at },
        OR: [{ supersededAt: null }, { supersededAt: { gt: at } }],
      },
      include: { lines: { orderBy: { lineNo: "asc" } } },
      orderBy: { effectiveAt: "desc" },
    });
    return row ? mapVersionRow(row) : null;
  }
}

export class PrismaApprovalPort implements ApprovalPort {
  async activeAssignment(scope: string, at: Date): Promise<ApproverAssignment | undefined> {
    const row = await prisma.approverAssignment.findFirst({
      where: {
        scope,
        validFrom: { lte: at },
        OR: [{ validTo: null }, { validTo: { gt: at } }],
      },
      orderBy: { validFrom: "desc" },
    });
    if (!row) return undefined;
    return {
      scope: row.scope,
      approverId: row.approverId,
      deputyId: row.deputyId,
      reviewerId: row.reviewerId,
      validFrom: row.validFrom,
      validTo: row.validTo,
    };
  }

  async addRecord(r: ApprovalRecord): Promise<void> {
    await prisma.approvalRecord.create({
      data: {
        id: r.id,
        subjectType: r.subjectType,
        subjectId: r.subjectId,
        requestedBy: r.requestedBy,
        decidedBy: r.decidedBy,
        decision: r.decision,
        asDeputy: r.asDeputy,
        comment: r.comment,
        decidedAt: r.decidedAt,
      },
    });
  }
}

export class LocalFileStore implements FileStore {
  constructor(private readonly baseDir = join(process.cwd(), ".storage", "m7")) {}

  async put(key: string, data: Uint8Array): Promise<void> {
    const safeRel = key.replace(/^[/\\]+/, "").replace(/\.\./g, "_");
    const fullPath = join(this.baseDir, safeRel);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, data);
  }
}

export function createPrismaBomRuntime(opts: {
  catalog: () => Promise<ItemCatalog>;
  now: () => Date;
  newId: () => string;
  tx?: Prisma.TransactionClient;
}): {
  bom: BomService;
  approvals: ApprovalPort;
  bomQuery: { getEffectiveBom(fgCode: string, at: Date): Promise<BomVersionRecord | null> };
} {
  const repo = new PrismaBomRepository(opts.tx);
  const approvals = new PrismaApprovalPort();
  const files = new LocalFileStore();
  const bom = new BomService({
    repo,
    approvals,
    files,
    catalog: opts.catalog,
    now: opts.now,
    newId: opts.newId,
  });
  const bomQuery = {
    getEffectiveBom: (fgCode: string, at: Date) => repo.findEffectiveAt(fgCode, at),
  };
  return { bom, approvals, bomQuery };
}
