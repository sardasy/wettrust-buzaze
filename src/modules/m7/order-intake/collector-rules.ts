export type ImapErrorCategory = "AUTH_ERROR" | "CONNECTION_ERROR";

export interface ImapErrorClassification {
  category: ImapErrorCategory;
  stage: "AUTH" | "CONNECT" | "FETCH";
  retryable: boolean;
  message: string;
}

export interface UidFetchPlan {
  mode: "SINCE_DATE" | "AFTER_UID" | "RESCAN_OVERLAP";
  sinceDate?: Date;
  afterUid?: bigint;
  uidValidityChanged: boolean;
  rescanRequiredFrom: Date | null;
}

/**
 * Exponential backoff for transient IMAP connection failures:
 * baseInterval * 2^(failures-1), capped at 60 minutes.
 */
export function computeBackoffMinutes(consecutiveFailures: number, baseIntervalMinutes: number): number {
  const base = Math.max(1, Math.min(60, Math.floor(baseIntervalMinutes || 5)));
  const exp = Math.max(0, Math.min(6, consecutiveFailures - 1));
  return Math.min(60, base * Math.pow(2, exp));
}

/**
 * Classify IMAP error into AUTH_ERROR (requires config fix) vs CONNECTION_ERROR (transient retry with backoff).
 */
export function classifyImapError(err: unknown, defaultStage: "CONNECT" | "FETCH" = "CONNECT"): ImapErrorClassification {
  const msg = err instanceof Error ? err.message : String(err ?? "IMAP 오류");
  const lower = msg.toLowerCase();
  const responseStatus =
    typeof err === "object" && err !== null && "authenticationFailed" in err
      ? Boolean((err as { authenticationFailed?: boolean }).authenticationFailed)
      : false;

  if (
    responseStatus ||
    /auth|login|credential|password|invalid user|no\s+.*login|access denied|permission/i.test(lower)
  ) {
    return {
      category: "AUTH_ERROR",
      stage: "AUTH",
      retryable: false,
      message: `IMAP 인증/권한 오류: ${msg}`,
    };
  }

  return {
    category: "CONNECTION_ERROR",
    stage: defaultStage,
    retryable: true,
    message: `IMAP 연결/조회 일시 오류: ${msg}`,
  };
}

/**
 * Distinguish non-retryable input replacement failures (oversized, corrupt/encrypted PDF, invalid header)
 * from transient retryable failures.
 */
export function classifyAttachmentFailure(errorMessage: string): { retryable: boolean; reason: string } {
  const lower = errorMessage.toLowerCase();
  const nonRetryable =
    lower.includes("크기 제한") ||
    lower.includes("10mb") ||
    lower.includes("%pdf-") ||
    lower.includes("손상") ||
    lower.includes("암호") ||
    lower.includes("encrypted") ||
    lower.includes("password") ||
    lower.includes("invalid_pdf") ||
    lower.includes("invalid_file");
  return {
    retryable: !nonRetryable,
    reason: errorMessage,
  };
}

/**
 * Plan IMAP fetch range based on UIDVALIDITY and checkpoint state (AC-01, AC-07, AC-08).
 * - First run (no savedUidValidity): fetch SINCE startFromDate (default today - 1 day) so old inbox history isn't dumped.
 * - Same UIDVALIDITY + savedLastUid: fetch UID > savedLastUid.
 * - UIDVALIDITY changed: NEVER reuse old UID; overlap-rescan from lastSuccessAt - 1 day (or startFromDate)
 *   and expose rescanRequiredFrom for operational UI.
 */
export function planUidFetchRange(input: {
  currentUidValidity: bigint;
  savedUidValidity: bigint | null;
  savedLastUid: bigint | null;
  startFromDate: Date | null;
  lastSuccessAt: Date | null;
  now?: Date;
}): UidFetchPlan {
  const now = input.now ?? new Date();
  const fallbackSince = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  if (input.savedUidValidity === null) {
    return {
      mode: "SINCE_DATE",
      sinceDate: input.startFromDate ?? fallbackSince,
      uidValidityChanged: false,
      rescanRequiredFrom: null,
    };
  }

  if (input.savedUidValidity !== input.currentUidValidity) {
    const overlapFrom = input.lastSuccessAt
      ? new Date(input.lastSuccessAt.getTime() - 24 * 60 * 60 * 1000)
      : (input.startFromDate ?? fallbackSince);
    return {
      mode: "RESCAN_OVERLAP",
      sinceDate: overlapFrom,
      uidValidityChanged: true,
      rescanRequiredFrom: overlapFrom,
    };
  }

  if (input.savedLastUid !== null) {
    return {
      mode: "AFTER_UID",
      afterUid: input.savedLastUid,
      uidValidityChanged: false,
      rescanRequiredFrom: null,
    };
  }

  return {
    mode: "SINCE_DATE",
    sinceDate: input.startFromDate ?? fallbackSince,
    uidValidityChanged: false,
    rescanRequiredFrom: null,
  };
}
