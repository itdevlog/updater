import type { MessageVars } from "@/lib/i18n/config";

export type Translate = (key: string, vars?: MessageVars) => string;

/**
 * Formats a duration with localized unit labels. Values stay compact because
 * the jobs table has one line per job and the detail page shows the same text.
 */
export function formatDuration(ms: number, t: Translate): string {
  const safe = Math.max(0, Math.round(ms));
  if (safe < 1_000) {
    return `${safe} ${t("jobs.units.milliseconds")}`;
  }

  const totalSeconds = Math.round(safe / 1_000);
  if (totalSeconds < 60) {
    return `${totalSeconds} ${t("jobs.units.seconds")}`;
  }

  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return seconds === 0
      ? `${totalMinutes} ${t("jobs.units.minutes")}`
      : `${totalMinutes} ${t("jobs.units.minutes")} ${seconds} ${t("jobs.units.seconds")}`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0
    ? `${hours} ${t("jobs.units.hours")}`
    : `${hours} ${t("jobs.units.hours")} ${minutes} ${t("jobs.units.minutes")}`;
}

/** Duration from `startedAt` to `finishedAt`, or null while not started. */
export function jobDuration(
  startedAt: number | null,
  finishedAt: number | null,
  now = Date.now(),
): number | null {
  if (startedAt === null) {
    return null;
  }
  return Math.max(0, (finishedAt ?? now) - startedAt);
}
