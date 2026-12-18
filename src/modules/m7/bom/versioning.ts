// 버전 상태 흐름(초안→승인→적용 중→대체됨, 반려·폐기)과 업로드 결과로 만들 버전 계획(B06~B08). 순수 함수.
import type { FgResult, Issue } from "./validate";
import { kstDate } from "../shared/time";

export type BomVersionStatus = "DRAFT" | "APPROVED" | "EFFECTIVE" | "SUPERSEDED" | "REJECTED" | "DISCARDED";

export interface BomVersionHead {
  id: string;
  finishedItemCode: string;
  versionNo: number;
  status: BomVersionStatus;
  effectiveFrom: string | null; // YYYY-MM-DD KST
  contentHash: string;
  createdBy: string;
}

export type VersionPlan =
  | { fgKey: string; action: "CREATE_DRAFT"; versionNo: number; discardDraftId: string | null; issues: Issue[] }
  | { fgKey: string; action: "SKIP_SAME"; issues: Issue[] }
  | { fgKey: string; action: "BLOCKED"; issues: Issue[] };

/** 완제품별 현재 버전 상태를 보고 만들지·건너뛸지·막을지 정합니다. */
export function planVersions(fgs: FgResult[], versionsByFg: Map<string, BomVersionHead[]>, immediately = false): VersionPlan[] {
  return fgs.map((fg) => {
    if (fg.status !== "PASS" || !fg.fgCode) return { fgKey: fg.fgKey, action: "BLOCKED", issues: [] };
    const vs = versionsByFg.get(fg.fgCode) ?? [];
    const approved = vs.find((v) => v.status === "APPROVED");
    if (approved && !immediately) {
      return {
        fgKey: fg.fgKey, action: "BLOCKED",
        issues: [{ ruleCode: "B07", severity: "ERROR", fgKey: fg.fgKey, message: `승인됐지만 아직 적용 전인 버전 v${approved.versionNo}이 있습니다. 먼저 적용하거나 취소해 주세요` }],
      };
    }
    const effective = vs.find((v) => v.status === "EFFECTIVE");
    if (effective && effective.contentHash === fg.contentHash) {
      return { fgKey: fg.fgKey, action: "SKIP_SAME", issues: [{ ruleCode: "B06", severity: "INFO", fgKey: fg.fgKey, message: `현재 적용 버전 v${effective.versionNo}과 내용이 같아 버전을 만들지 않습니다` }] };
    }
    const draft = vs.find((v) => v.status === "DRAFT") ?? (immediately ? approved : undefined);
    const issues: Issue[] = draft
      ? [{ ruleCode: "B08", severity: "WARNING", fgKey: fg.fgKey, message: `대기 버전 v${draft.versionNo}을 폐기하고 새 버전을 저장합니다` }]
      : [];
    const versionNo = vs.reduce((m, v) => Math.max(m, v.versionNo), 0) + 1;
    return { fgKey: fg.fgKey, action: "CREATE_DRAFT", versionNo, discardDraftId: draft?.id ?? null, issues };
  });
}

export type VersionAction = "APPROVE" | "REJECT" | "DISCARD" | "CANCEL" | "APPLY" | "SUPERSEDE";

const TRANSITIONS: Record<VersionAction, { from: BomVersionStatus[]; to: BomVersionStatus }> = {
  APPROVE: { from: ["DRAFT"], to: "APPROVED" },
  REJECT: { from: ["DRAFT"], to: "REJECTED" },
  DISCARD: { from: ["DRAFT"], to: "DISCARDED" },
  CANCEL: { from: ["APPROVED"], to: "DISCARDED" },
  APPLY: { from: ["APPROVED"], to: "EFFECTIVE" },
  SUPERSEDE: { from: ["EFFECTIVE"], to: "SUPERSEDED" },
};

export function transition(status: BomVersionStatus, action: VersionAction): BomVersionStatus {
  const t = TRANSITIONS[action];
  if (!t.from.includes(status)) throw new Error(`상태 ${status}에서 ${action}을(를) 할 수 없습니다`);
  return t.to;
}

/** 매일 00:05 KST 작업과 승인 직후에 적용할 버전: 승인됨 + 적용일이 오늘 이하. 적용일이 비면 버튼으로만. */
export function dueForActivation(versions: BomVersionHead[], now: Date): BomVersionHead[] {
  const today = kstDate(now);
  return versions.filter((v) => v.status === "APPROVED" && v.effectiveFrom !== null && v.effectiveFrom <= today);
}
