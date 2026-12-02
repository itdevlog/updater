import type { JobResult } from "@/lib/domain/job";

const ITEM_STATUSES_NEEDING_ATTENTION = new Set(["error", "failed", "unknown", "skipped"]);
const JOB_ITEM_STATUS_KEYS = [
  "ok",
  "update_available",
  "unknown",
  "error",
  "skipped",
  "failed",
] as const;
const JOB_PHASE_KEYS = ["preflight", "mutate", "postcheck"] as const;
const JOB_RESULT_COUNT_KEYS = [
  "total",
  "succeeded",
  "failed",
  "skipped",
  "error",
  "ok",
  "update_available",
  "unknown",
] as const;

/**
 * A job can be terminal-successful while individual items failed, were unknown
 * or were skipped. Any such summary must render as a warning, never as an
 * unconditional green result.
 */
export function jobResultNeedsAttention(result: JobResult | null | undefined): boolean {
  if (result === null || result === undefined) {
    return false;
  }

  return (
    (result.warnings !== undefined && result.warnings.length > 0) ||
    result.items?.some((item) => ITEM_STATUSES_NEEDING_ATTENTION.has(item.status)) === true ||
    result.recheck?.ok === false ||
    (result.counts?.failed ?? 0) > 0 ||
    (result.counts?.error ?? 0) > 0
  );
}

/** Batch warnings must consider the whole batch, not only the visible page. */
export function batchResultsNeedAttention(
  results: ReadonlyArray<JobResult | null | undefined>,
): boolean {
  return results.some((result) => jobResultNeedsAttention(result));
}

export function jobItemStatusKey(status: string): string {
  return (JOB_ITEM_STATUS_KEYS as readonly string[]).includes(status)
    ? `jobs.itemStatus.${status}`
    : status;
}

export function jobPhaseKey(phase: string): string {
  return (JOB_PHASE_KEYS as readonly string[]).includes(phase)
    ? `jobs.result.phase.${phase}`
    : phase;
}

export function jobCountKey(key: string): string {
  return (JOB_RESULT_COUNT_KEYS as readonly string[]).includes(key)
    ? `jobs.result.count.${key}`
    : key;
}
