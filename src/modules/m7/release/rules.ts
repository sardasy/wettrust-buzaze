/**
 * WP-08A 시장출하 판정과 LOT 추적 — 순수 도메인 규칙 (Prisma/pg import 금지)
 */

export type ReleaseDecisionValue = "PASS" | "HOLD" | "FAIL";

export const UNIMPLEMENTED_TRACE_STAGES = [
  {
    stage: "RETURN",
    label: "반품 처리",
    implemented: false,
    reason: "WP-09 미구현 단계",
  },
  {
    stage: "RECALL",
    label: "회수(리콜) 관리",
    implemented: false,
    reason: "WP-09 미구현 단계",
  },
  {
    stage: "SETTLEMENT",
    label: "매출·정산 연결",
    implemented: false,
    reason: "차기 단계 미구현",
  },
] as const;

/**
 * M-3: 공백·대소문자만 정규화한다. 앞자리 0은 절대 제거하지 않는다.
 */
export function normalizeLotNo(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toUpperCase();
}

/**
 * 앞자리 0 차이만 있는 LOT 충돌 경고(LEADING_ZERO_CONFLICT) 판별용 비교 키.
 * 실제 식별 키로 쓰지 않고 경고 감지에만 사용한다.
 */
export function leadingZeroComparableKey(normalizedLotNo: string): string {
  return normalizedLotNo.replace(/(^|[^0-9])0+(?=[0-9])/g, "$1");
}

export function hasLeadingZeroConflict(
  candidateNormalized: string,
  existingNormalizedList: string[]
): string | null {
  const candidateKey = leadingZeroComparableKey(candidateNormalized);
  for (const existing of existingNormalizedList) {
    if (
      existing !== candidateNormalized &&
      leadingZeroComparableKey(existing) === candidateKey
    ) {
      return existing;
    }
  }
  return null;
}

/**
 * M-5: ECOUNT 판매입력 적요(비고)에 넣는 역추적 키
 * 형식: SCM:{생산발주번호}:{LOT}:{출하줄 키}
 */
export function buildEcountTraceKey(params: {
  productionOrderNo?: string | null;
  lotNo?: string | null;
  lineKey: string;
}): string {
  const po = (params.productionOrderNo ?? "").trim() || "NO-PO";
  const lot = (params.lotNo ?? "").trim() || "NO-LOT";
  const key = params.lineKey.trim();
  return `SCM:${po}:${lot}:${key}`;
}

export interface ParsedEcountTraceKey {
  raw: string;
  productionOrderNo: string;
  lotNo: string;
  lineKey: string;
}

export function parseEcountTraceKey(text: string): ParsedEcountTraceKey | null {
  const m = text.match(/SCM:([^:\s|]+):([^:\s|]+):([^\s|]+)/);
  if (!m) return null;
  return {
    raw: m[0],
    productionOrderNo: m[1],
    lotNo: m[2],
    lineKey: m[3],
  };
}

/**
 * P2-7: 적요(비고 23열, 최대 100자)에서 추적 키 길이를 먼저 확보한다.
 * 기존 비고가 길면 기존 비고를 줄이고, 추적 키는 절대 잘리지 않게 유지한다.
 */
export function formatRemarkWithTraceKey(
  existingNote: string | null | undefined,
  traceKey: string,
  maxLen = 100
): string {
  const key = traceKey.trim();
  const note = (existingNote ?? "").trim();
  if (!note) return key.slice(0, maxLen);
  const sep = " | ";
  const availableForNote = maxLen - key.length - sep.length;
  if (availableForNote <= 0) {
    return key.slice(0, maxLen);
  }
  const trimmedNote =
    note.length > availableForNote ? note.slice(0, availableForNote) : note;
  return `${trimmedNote}${sep}${key}`;
}

export class ReleaseRuleError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400
  ) {
    super(message);
    this.name = "ReleaseRuleError";
  }
}

export function validateReleaseDecisionInput(params: {
  decision: string;
  reason: string;
  decidedByName: string;
  evidenceCount: number;
  passwordRequired: boolean;
  reauthenticated: boolean;
}): ReleaseDecisionValue {
  if (
    params.decision !== "PASS" &&
    params.decision !== "HOLD" &&
    params.decision !== "FAIL"
  ) {
    throw new ReleaseRuleError(
      "INVALID_DECISION",
      "시장출하 판정은 PASS, HOLD, FAIL 중 하나여야 합니다."
    );
  }
  if (!params.reason.trim()) {
    throw new ReleaseRuleError(
      "REASON_REQUIRED",
      "판정 사유를 입력해야 합니다."
    );
  }
  if (!params.decidedByName.trim()) {
    throw new ReleaseRuleError(
      "DECIDER_NAME_REQUIRED",
      "실제 판정자 성명을 입력해야 합니다."
    );
  }
  if (params.passwordRequired && !params.reauthenticated) {
    throw new ReleaseRuleError(
      "REAUTH_REQUIRED",
      "시장출하 판정 저장을 위해 비밀번호 재인증이 필요합니다.",
      401
    );
  }
  // M-1 / AC-09: 증빙 없는 PASS 차단
  if (params.decision === "PASS" && params.evidenceCount < 1) {
    throw new ReleaseRuleError(
      "EVIDENCE_REQUIRED",
      "COA 등 증빙 자료가 1건 이상 등록되지 않은 LOT는 PASS 판정할 수 없습니다."
    );
  }
  return params.decision;
}
