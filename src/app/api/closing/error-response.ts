import { jsonResponse } from "@/lib/json";
import {
  ClosingConfirmBlockedError,
  ClosingNotReconciledError,
  ClosingPeriodLockedError,
  ClosingPeriodNotFoundError,
} from "@/modules/closing";

export function toClosingErrorResponse(err: unknown, fallbackMessage: string) {
  if (err instanceof ClosingPeriodLockedError) {
    return jsonResponse({ code: err.code, error: err.message }, 409);
  }
  if (err instanceof ClosingNotReconciledError) {
    return jsonResponse({ code: err.code, error: err.message }, 409);
  }
  if (err instanceof ClosingConfirmBlockedError) {
    return jsonResponse(
      { code: err.code, error: err.message, blockingCount: err.blockingCount },
      409
    );
  }
  if (err instanceof ClosingPeriodNotFoundError) {
    return jsonResponse({ code: err.code, error: err.message }, 404);
  }
  const message = err instanceof Error ? err.message : fallbackMessage;
  return jsonResponse({ error: message }, 400);
}
