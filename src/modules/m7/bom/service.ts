// bom 유스케이스. 저장소·시계·ID는 주입합니다. ECOUNT에 쓰지 않습니다(FF-10).
import { readWorkbook, writeIssueReport, type Sheet } from "../excel-io";
import type { ItemCatalog } from "../item-master";
import {
  type ApprovalRecord, type ApproverAssignment, type AuthResult, authorize, isRecordableBlock,
} from "../approval";
import { sha256, stableStringify } from "../shared/hash";
import { kstDate } from "../shared/time";
import type { BomRepository, BomVersionRecord, FileStore, UploadStatus } from "./ports";
import { type Issue, summarize, validateUpload } from "./validate";
import { dueForActivation, planVersions, transition, type VersionPlan } from "./versioning";
import { validateStoredVersion } from "./stored-validation";
import { BOM_HEADER, SHEET_BOM } from "./template";

export interface ApprovalPort {
  activeAssignment(scope: string, at: Date): Promise<ApproverAssignment | undefined>;
  addRecord(r: ApprovalRecord): Promise<void>;
}

export interface BomServiceDeps {
  repo: BomRepository;
  approvals: ApprovalPort;
  files: FileStore;
  catalog: () => Promise<ItemCatalog>;
  now: () => Date;
  newId: () => string;
}

export const APPROVAL_SCOPE = "M7";
export const SUBJECT_BOM_VERSION = "BOM_VERSION";

export class BomError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export class BomService {
  constructor(private d: BomServiceDeps) {}

  /** 엑셀 업로드. 같은 파일(SHA-256)이면 이전 배치를 그대로 돌려줍니다(F04, FF-04). */
  async upload(input: { file: Uint8Array; fileName: string; uploadedBy: string; immediately?: boolean }) {
    const sha = sha256(input.file);
    const existing = await this.d.repo.findBatchBySha(sha);
    if (existing && existing.status !== "REJECTED") {
      const b = await this.d.repo.getBatch(existing.id);
      return { batchId: existing.id, reused: true, status: existing.status, createdVersionIds: b?.versionIds ?? [], appliedVersionIds: [] as string[], issueCount: b?.issues.length ?? 0, plans: [] as VersionPlan[], summary: null };
    }
    const now = this.d.now();
    const sheets = await readWorkbook(input.file);
    const catalog = await this.d.catalog();
    const v = validateUpload(sheets, catalog, kstDate(now));
    const fgCodes = v.fgs.map((f) => f.fgCode).filter((c): c is string => !!c);
    const heads = await this.d.repo.listVersionHeads(fgCodes);
    const plans = v.fileRejected ? [] : planVersions(v.fgs, heads, input.immediately);
    const failedImmediateUpload = input.immediately && (v.fileRejected || plans.some((p) => p.action === "BLOCKED"));
    if (input.immediately && !failedImmediateUpload) {
      for (const fg of v.fgs) {
        if (fg.effectiveFrom && fg.effectiveFrom > kstDate(now)) {
          fg.issues.push({
            ruleCode: "APPLY_EARLY", severity: "WARNING", fgKey: fg.fgKey,
            message: `예정일 ${fg.effectiveFrom} 전에 즉시 적용됩니다`,
          });
        }
      }
    }

    const batchId = this.d.newId();
    const newVersions: BomVersionRecord[] = [];
    const discard: string[] = [];
    for (const p of plans) {
      if (failedImmediateUpload || p.action !== "CREATE_DRAFT") continue;
      const fg = v.fgs.find((f) => f.fgKey === p.fgKey)!;
      if (p.discardDraftId) discard.push(p.discardDraftId);
      newVersions.push({
        id: this.d.newId(), finishedItemCode: fg.fgCode!, versionNo: p.versionNo, status: "DRAFT",
        effectiveFrom: fg.effectiveFrom, contentHash: fg.contentHash!, createdBy: input.uploadedBy,
        baseQty: fg.baseQty!, sourceDoc: fg.sourceDoc!, batchId, createdAt: now,
        decidedAt: null, effectiveAt: null, supersededAt: null,
        lines: fg.lines.map((l) => ({
          lineNo: l.lineNo, stage: l.stage, materialItemCode: l.materialCode, qtyPerBase: l.qtyPerBase,
          unit: l.unit, lossRatePct: l.lossRatePct, note: l.note, sourceRef: l.sourceRef,
        })),
      });
    }
    const status: UploadStatus = failedImmediateUpload || v.fileRejected || newVersions.length + plans.filter((p) => p.action === "SKIP_SAME").length === 0
      ? "REJECTED"
      : plans.every((p) => p.action !== "BLOCKED") ? "VALIDATED" : "PARTIAL";
    if (existing && existing.status === "REJECTED" && status === "REJECTED") {
      const b = await this.d.repo.getBatch(existing.id);
      return { batchId: existing.id, reused: true, status: existing.status, createdVersionIds: b?.versionIds ?? [], appliedVersionIds: [] as string[], issueCount: b?.issues.length ?? 0, plans: [] as VersionPlan[], summary: null };
    }
    const blobKey = `bom-uploads/${sha}.xlsx`;
    await this.d.files.put(blobKey, input.file);
    const issues: Issue[] = [...v.fileIssues, ...v.fgs.flatMap((f) => f.issues), ...plans.flatMap((p) => p.issues)];
    const applications = input.immediately ? newVersions.map((version) => this.application(version, input.uploadedBy, now, "BOM 업로드 즉시 적용")) : [];
    await this.d.repo.saveUpload({
      replaceRejectedBatchId: existing?.status === "REJECTED" ? existing.id : undefined,
      batch: {
        id: batchId, fileName: input.fileName, fileSha256: sha, fileBlobKey: blobKey,
        templateVersion: String(sheets["작성규칙"] ? "v2" : "unknown"), status,
        uploadedBy: input.uploadedBy, uploadedAt: now, header: sheets[SHEET_BOM]?.header ?? [...BOM_HEADER],
      },
      stagingRows: v.stagingRows, issues, newVersions, discardVersionIds: discard, applications,
    });
    return { batchId, reused: false, status, createdVersionIds: newVersions.map((x) => x.id), appliedVersionIds: applications.map((x) => x.subjectId), issueCount: issues.length, plans, summary: summarize(v) };
  }

  private application(version: BomVersionRecord, actor: string, at: Date, comment: string): ApprovalRecord {
    return {
      id: this.d.newId(), subjectType: SUBJECT_BOM_VERSION, subjectId: version.id, requestedBy: version.createdBy,
      decidedBy: actor, decision: "APPLIED", asDeputy: false, comment, decidedAt: at,
    };
  }

  private async pendingReview(now: Date) {
    const versions = await this.d.repo.listPending();
    const catalog = await this.d.catalog();
    const heads = await this.d.repo.listVersionHeads([...new Set(versions.map((v) => v.finishedItemCode))]);
    const targets = versions.map((version) => {
      const codes = heads.get(version.finishedItemCode) ?? [];
      const current = codes.find((head) => head.status === "EFFECTIVE");
      const issues = validateStoredVersion(version, catalog, kstDate(now));
      if (current && current.versionNo >= version.versionNo) {
        issues.push({ ruleCode: "OLDER_VERSION", severity: "ERROR", message: "현재 적용 버전보다 오래된 버전입니다" });
      }
      if (codes.filter((head) => head.status === "DRAFT" || head.status === "APPROVED").length > 1) {
        issues.push({ ruleCode: "MULTIPLE_PENDING", severity: "ERROR", message: "동일 완제품에 적용 대기 버전이 여러 개 있습니다" });
      }
      return {
        id: version.id, finishedItemCode: version.finishedItemCode, versionNo: version.versionNo, status: version.status,
        finishedItemName: catalog.get(version.finishedItemCode)?.name ?? version.finishedItemCode,
        currentVersionNo: current?.versionNo ?? null, currentVersionId: current?.id ?? null,
        effectiveFrom: version.effectiveFrom, lineCount: version.lines.length, issues,
        eligible: !issues.some((issue) => issue.severity === "ERROR"),
      };
    });
    const token = sha256(stableStringify(JSON.parse(JSON.stringify({ versions, targets }))));
    return { versions, targets, token };
  }

  async previewPendingApplications() {
    const { targets, token } = await this.pendingReview(this.d.now());
    return { targets, token };
  }

  async applyReviewedVersions(token: string, actor: string) {
    const now = this.d.now();
    const review = await this.pendingReview(now);
    if (review.token !== token) throw new BomError("STALE_BOM_PREVIEW", "BOM 적용 대상이 변경되었습니다. 다시 미리보세요.");
    const eligible = new Set(review.targets.filter((target) => target.eligible).map((target) => target.id));
    if (!eligible.size) throw new BomError("NO_APPLICABLE_BOMS", "검증을 통과한 적용 대상이 없습니다.");
    const records = review.versions.filter((version) => eligible.has(version.id))
      .map((version) => this.application(version, actor, now, "기존 BOM 검증 후 일괄 적용"));
    await this.d.repo.publish(records);
    return { activatedCount: records.length, activatedIds: records.map((record) => record.subjectId) };
  }

  /** 올린 파일과 같은 줄 순서로 규칙 코드·설명 열을 붙인 오류 보고서. */
  async issueReport(batchId: string): Promise<Uint8Array> {
    const b = await this.d.repo.getBatch(batchId);
    if (!b) throw new BomError("NOT_FOUND", "배치가 없습니다");
    const sheet: Sheet = { name: SHEET_BOM, header: b.batch.header, rows: b.rows.map((r) => ({ rowNumber: r.rowNumber, cells: r.raw })) };
    const byRow = new Map<number, { ruleCode: string; message: string }[]>();
    const fileIssues: { ruleCode: string; message: string }[] = [];
    for (const i of b.issues) {
      if (i.rowNumber) byRow.set(i.rowNumber, [...(byRow.get(i.rowNumber) ?? []), i]);
      else fileIssues.push(i);
    }
    return writeIssueReport(sheet, byRow, fileIssues);
  }

  private async decide(versionId: string, actorId: string): Promise<{ v: BomVersionRecord; auth: AuthResult; now: Date }> {
    const v = await this.d.repo.getVersion(versionId);
    if (!v) throw new BomError("NOT_FOUND", "버전이 없습니다");
    const now = this.d.now();
    const a = await this.d.approvals.activeAssignment(APPROVAL_SCOPE, now);
    return { v, auth: authorize(a, v.createdBy, actorId), now };
  }

  private async record(v: BomVersionRecord, actorId: string, decision: ApprovalRecord["decision"], asDeputy: boolean, comment: string | null, now: Date) {
    await this.d.approvals.addRecord({
      id: this.d.newId(), subjectType: SUBJECT_BOM_VERSION, subjectId: v.id, requestedBy: v.createdBy,
      decidedBy: actorId, decision, asDeputy, comment, decidedAt: now,
    });
  }

  private async guard(versionId: string, actorId: string) {
    const r = await this.decide(versionId, actorId);
    if (!r.auth.ok) {
      if (isRecordableBlock(r.auth)) await this.record(r.v, actorId, "BLOCKED_SELF", false, r.auth.message, r.now);
      throw new BomError(r.auth.code, r.auth.message);
    }
    return { ...r, asDeputy: r.auth.asDeputy };
  }

  async approve(versionId: string, actorId: string, comment: string | null = null) {
    const { v, asDeputy, now } = await this.guard(versionId, actorId);
    transition(v.status, "APPROVE");
    await this.d.repo.setStatus(v.id, "DRAFT", "APPROVED", now);
    await this.record(v, actorId, "APPROVED", asDeputy, comment, now);
    // 적용일이 오늘 이하이면 승인 즉시 적용(R14 경고 케이스 포함)
    if (dueForActivation([{ ...v, status: "APPROVED" }], now).length) await this.d.repo.activate(v.id, now);
  }

  async reject(versionId: string, actorId: string, reason: string) {
    if (!reason?.trim()) throw new BomError("REASON_REQUIRED", "반려 사유가 필요합니다");
    const { v, asDeputy, now } = await this.guard(versionId, actorId);
    transition(v.status, "REJECT");
    await this.d.repo.setStatus(v.id, "DRAFT", "REJECTED", now);
    await this.record(v, actorId, "REJECTED", asDeputy, reason, now);
  }

  /** 작성자 본인의 초안 취소 */
  async discard(versionId: string, actorId: string) {
    const v = await this.d.repo.getVersion(versionId);
    if (!v) throw new BomError("NOT_FOUND", "버전이 없습니다");
    if (v.createdBy !== actorId) throw new BomError("NOT_AUTHOR", "작성자만 초안을 취소할 수 있습니다");
    transition(v.status, "DISCARD");
    await this.d.repo.setStatus(v.id, "DRAFT", "DISCARDED", this.d.now());
  }

  /** 승인됨(적용 전) 취소. 승인자만, 사유 필수, 월 검토 대상. */
  async cancel(versionId: string, actorId: string, reason: string) {
    if (!reason?.trim()) throw new BomError("REASON_REQUIRED", "취소 사유가 필요합니다");
    const { v, asDeputy, now } = await this.guard(versionId, actorId);
    transition(v.status, "CANCEL");
    await this.d.repo.setStatus(v.id, "APPROVED", "DISCARDED", now);
    await this.record(v, actorId, "CANCELLED", asDeputy, reason, now);
  }

  /** 적용 버튼(적용일 없는 버전, 예: 구 재고 소진 후 전환). 승인자·대리 승인자만. */
  async applyNow(versionId: string, actorId: string) {
    const v = await this.d.repo.getVersion(versionId);
    if (!v) throw new BomError("NOT_FOUND", "버전이 없습니다");
    const now = this.d.now();
    const a = await this.d.approvals.activeAssignment(APPROVAL_SCOPE, now);
    if (!a || (actorId !== a.approverId && actorId !== a.deputyId)) throw new BomError("NOT_APPROVER", "승인자만 적용할 수 있습니다");
    transition(v.status, "APPLY");
    await this.d.repo.activate(v.id, now);
  }

  /** 매일 00:05 KST 작업 */
  async runDailyActivation(): Promise<string[]> {
    const now = this.d.now();
    const due = dueForActivation(await this.d.repo.listApproved(), now);
    for (const v of due) await this.d.repo.activate(v.id, now);
    return due.map((v) => v.id);
  }

  /** 공개 조회: MRP·생산발주는 이 함수로만 BOM을 읽습니다. */
  getEffectiveBom(finishedItemCode: string, at: Date) {
    return this.d.repo.findEffectiveAt(finishedItemCode, at);
  }

  getBomVersion(id: string) {
    return this.d.repo.getVersion(id);
  }
}
