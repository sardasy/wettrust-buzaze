// bom 모듈 공개 API. 다른 모듈은 이 파일만 import합니다(FF-06).
export { BomService, BomError, APPROVAL_SCOPE, SUBJECT_BOM_VERSION, type ApprovalPort, type BomServiceDeps } from "./service";
export type { BomVersionRecord, BomLineRecord, BomRepository, BatchRecord, FileStore } from "./ports";
export type { PackagingStage } from "./template";
export type { BomVersionStatus } from "./versioning";
