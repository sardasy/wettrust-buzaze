import type { ApprovalRecord } from "../../approval";
// 메모리 저장소: 테스트와 Prisma 어댑터의 기준 동작. DB 제약(부분 유니크·승인 후 줄 잠금)을 같은 규칙으로 흉내 냅니다.
import type { BatchRecord, BomRepository, BomVersionRecord, FileStore, SaveUploadInput } from "../ports";
import type { BomVersionHead, BomVersionStatus } from "../versioning";
import type { Issue } from "../validate";
import type { Cell } from "../../excel-io";

export class MemoryBomRepository implements BomRepository {
  batches = new Map<string, { batch: BatchRecord; rows: { rowNumber: number; raw: Cell[] }[]; issues: Issue[]; versionIds: string[] }>();
  versions = new Map<string, BomVersionRecord>();
  applications: ApprovalRecord[] = [];

  async findBatchBySha(sha: string) {
    for (const b of this.batches.values()) if (b.batch.fileSha256 === sha) return b.batch;
    return null;
  }
  async getBatch(id: string) {
    return this.batches.get(id) ?? null;
  }
  async saveUpload(i: SaveUploadInput) {
    if (i.replaceRejectedBatchId) {
      const prev = this.batches.get(i.replaceRejectedBatchId);
      if (prev?.batch.status === "REJECTED") {
        this.batches.delete(i.replaceRejectedBatchId);
      }
    }
    if ([...this.batches.values()].some((b) => b.batch.fileSha256 === i.batch.fileSha256)) throw new Error("unique fileSha256");
    for (const id of i.discardVersionIds) {
      const version = this.versions.get(id);
      if (!version || (version.status !== "DRAFT" && !(i.applications?.length && version.status === "APPROVED"))) {
        throw new Error("BOM is no longer pending");
      }
      version.status = "DISCARDED";
    }
    for (const v of i.newVersions) {
      this.checkOnePending(v.finishedItemCode, v.id);
      this.versions.set(v.id, cloneVersion(v));
    }
    this.batches.set(i.batch.id, {
      batch: i.batch,
      rows: i.stagingRows.map((r) => ({ rowNumber: r.rowNumber, raw: r.raw })),
      issues: i.issues,
      versionIds: i.newVersions.map((v) => v.id),
    });
    if (i.applications?.length) await this.publish(i.applications);
  }
  async listVersionHeads(fgCodes: string[]) {
    const m = new Map<string, BomVersionHead[]>();
    for (const v of this.versions.values()) {
      if (!fgCodes.includes(v.finishedItemCode)) continue;
      m.set(v.finishedItemCode, [...(m.get(v.finishedItemCode) ?? []), v]);
    }
    return m;
  }
  async getVersion(id: string) {
    const v = this.versions.get(id);
    return v ? cloneVersion(v) : null;
  }
  async setStatus(id: string, from: BomVersionStatus, to: BomVersionStatus, at: Date) {
    const v = this.mustStatus(id, from);
    v.status = to;
    if (to === "APPROVED" || to === "REJECTED") v.decidedAt = at;
  }
  async activate(id: string, at: Date) {
    const v = this.mustStatus(id, "APPROVED");
    this.makeEffective(v, at);
  }

  async listPending() {
    return [...this.versions.values()].filter((v) => v.status === "DRAFT" || v.status === "APPROVED")
      .sort((a, b) => a.finishedItemCode.localeCompare(b.finishedItemCode) || a.versionNo - b.versionNo)
      .map(cloneVersion);
  }

  async publish(records: ApprovalRecord[]) {
    const targets = records.map((record) => {
      const version = this.versions.get(record.subjectId);
      if (!version || (version.status !== "APPROVED" && version.status !== "DRAFT")) throw new Error("BOM is no longer pending");
      return { version, record };
    });
    for (const { version, record } of targets) {
      this.makeEffective(version, record.decidedAt);
      version.decidedAt ??= record.decidedAt;
      this.applications.push(record);
    }
  }

  private makeEffective(v: BomVersionRecord, at: Date) {
    for (const o of this.versions.values()) {
      if (o.finishedItemCode === v.finishedItemCode && o.status === "EFFECTIVE") {
        o.status = "SUPERSEDED";
        o.supersededAt = at;
      }
    }
    v.status = "EFFECTIVE";
    v.effectiveAt = at;
  }
  async listApproved() {
    return [...this.versions.values()].filter((v) => v.status === "APPROVED").map((v) => cloneVersion(v));
  }
  async findEffectiveAt(fgCode: string, at: Date) {
    const v = [...this.versions.values()].find(
      (x) => x.finishedItemCode === fgCode && x.effectiveAt && x.effectiveAt <= at && (!x.supersededAt || at < x.supersededAt),
    );
    return v ? cloneVersion(v) : null;
  }
  /** 승인 후 줄 변경 시도(bom_line_lock 트리거와 같은 규칙) */
  mutateLines(id: string, fn: (v: BomVersionRecord) => void) {
    const v = this.versions.get(id)!;
    if (v.status !== "DRAFT") throw new Error("BOM line is locked after approval");
    fn(v);
  }
  private mustStatus(id: string, s: BomVersionStatus) {
    const v = this.versions.get(id);
    if (!v || v.status !== s) throw new Error(`version ${id} is not ${s}`);
    return v;
  }
  private checkOnePending(fg: string, exceptId: string) {
    const pending = [...this.versions.values()].filter(
      (v) => v.finishedItemCode === fg && v.id !== exceptId && (v.status === "DRAFT" || v.status === "APPROVED"),
    );
    if (pending.length) throw new Error("bom_one_pending");
  }
}

export class MemoryFileStore implements FileStore {
  files = new Map<string, Uint8Array>();
  async put(key: string, data: Uint8Array) {
    this.files.set(key, data);
  }
}

/** Decimal은 불변이므로 줄 배열만 새로 만들면 충분합니다(structuredClone은 Decimal을 복제하지 못함). */
function cloneVersion<T extends BomVersionRecord>(v: T): T {
  return { ...v, lines: v.lines.map((l) => ({ ...l })) };
}
