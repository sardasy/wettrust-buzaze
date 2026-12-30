import type { ApprovalRecord } from "../approval";
// bom 모듈이 저장소에 요구하는 것. Prisma 어댑터와 메모리 어댑터가 같은 계약을 따릅니다.
import type { Decimal } from "../shared/decimal";
import type { Cell } from "../excel-io";
import type { Issue, StagingRow } from "./validate";
import type { BomVersionHead, BomVersionStatus } from "./versioning";
import type { PackagingStage } from "./template";

export type UploadStatus = "VALIDATED" | "PARTIAL" | "REJECTED";

export interface BatchRecord {
  id: string;
  fileName: string;
  fileSha256: string;
  fileBlobKey: string;
  templateVersion: string;
  status: UploadStatus;
  uploadedBy: string;
  uploadedAt: Date;
  header: string[]; // 오류 보고서용 원본 머리글
}

export interface BomLineRecord {
  lineNo: string;
  stage: PackagingStage;
  materialItemCode: string;
  qtyPerBase: Decimal;
  unit: string;
  lossRatePct: Decimal;
  note: string | null;
  sourceRef: string | null;
}

export interface BomVersionRecord extends BomVersionHead {
  baseQty: number;
  sourceDoc: string;
  batchId: string;
  createdAt: Date;
  decidedAt: Date | null;
  effectiveAt: Date | null;
  supersededAt: Date | null;
  lines: BomLineRecord[];
}

export interface SaveUploadInput {
  batch: BatchRecord;
  stagingRows: StagingRow[];
  issues: Issue[];
  newVersions: BomVersionRecord[];
  discardVersionIds: string[];
  applications?: ApprovalRecord[];
  /** 이전 REJECTED 배치를 기준정보 보완 후 재업로드로 대체할 때 지정 */
  replaceRejectedBatchId?: string;
}

export interface BomRepository {
  findBatchBySha(sha: string): Promise<BatchRecord | null>;
  getBatch(id: string): Promise<{ batch: BatchRecord; rows: { rowNumber: number; raw: Cell[] }[]; issues: Issue[]; versionIds: string[] } | null>;
  /** 한 트랜잭션: 배치·스테이징·이슈·새 초안 저장, 이전 초안 폐기. */
  saveUpload(input: SaveUploadInput): Promise<void>;
  listVersionHeads(fgCodes: string[]): Promise<Map<string, BomVersionHead[]>>;
  getVersion(id: string): Promise<BomVersionRecord | null>;
  setStatus(id: string, from: BomVersionStatus, to: BomVersionStatus, at: Date): Promise<void>;
  /** 한 트랜잭션: 같은 완제품의 적용 중 버전을 대체됨으로, 이 버전을 적용 중으로. */
  activate(id: string, at: Date): Promise<void>;
  listApproved(): Promise<BomVersionRecord[]>;
  listPending(): Promise<BomVersionRecord[]>;
  publish(records: ApprovalRecord[]): Promise<void>;
  /** 날짜 시점에 적용 중이던 버전(적용 시각 ≤ at < 대체 시각). */
  findEffectiveAt(fgCode: string, at: Date): Promise<BomVersionRecord | null>;
}

export interface FileStore {
  put(key: string, data: Uint8Array): Promise<void>;
}
