import { DEFAULT_LOCALE, t, type Locale } from "@/lib/i18n/config";

const PLACEHOLDER = "—";

const BYTE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;

function unit(locale: Locale, key: string): string {
  return t(locale, `format.units.${key}`);
}

function numberFormatter(locale: Locale): Intl.NumberFormat {
  return new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", {
    maximumFractionDigits: 1,
  });
}

/**
 * Formats a timestamp for display in server-side rendered pages. UTC is the
 * default so the server and the hydrated client always produce identical text;
 * callers that show settings-aware times pass the stored IANA timezone.
 */
export function formatDateTime(
  value: number | Date | null | undefined,
  locale: Locale = DEFAULT_LOCALE,
  timeZone = "UTC",
): string {
  if (value === null || value === undefined) {
    return PLACEHOLDER;
  }

  const timestamp = value instanceof Date ? value.getTime() : value;
  if (!Number.isFinite(timestamp)) {
    return PLACEHOLDER;
  }

  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(timestamp);
}

/**
 * Formats a duration using compact units ("1м 5с"). Only the two most
 * significant non-zero units are shown so table cells stay readable.
 */
export function formatDuration(ms: number, locale: Locale = DEFAULT_LOCALE): string {
  if (!Number.isFinite(ms)) {
    return PLACEHOLDER;
  }

  const safe = Math.max(0, Math.round(ms));
  if (safe === 0) {
    return `0${unit(locale, "second")}`;
  }
  if (safe < 1_000) {
    return `${safe}${unit(locale, "millisecond")}`;
  }

  const totalSeconds = Math.round(safe / 1_000);
  if (totalSeconds < 60) {
    return `${totalSeconds}${unit(locale, "second")}`;
  }

  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return seconds === 0
      ? `${totalMinutes}${unit(locale, "minute")}`
      : `${totalMinutes}${unit(locale, "minute")} ${seconds}${unit(locale, "second")}`;
  }

  const totalHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (totalHours < 24) {
    return minutes === 0
      ? `${totalHours}${unit(locale, "hour")}`
      : `${totalHours}${unit(locale, "hour")} ${minutes}${unit(locale, "minute")}`;
  }

  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  const parts = [`${days}${unit(locale, "day")}`];
  if (hours > 0) {
    parts.push(`${hours}${unit(locale, "hour")}`);
  }
  if (minutes > 0) {
    parts.push(`${minutes}${unit(locale, "minute")}`);
  }

  return parts.join(" ");
}

/** Formats a byte count using binary units (1 КБ = 1024 Б). */
export function formatBytes(bytes: number, locale: Locale = DEFAULT_LOCALE): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return PLACEHOLDER;
  }

  let value = Math.round(bytes);
  let index = 0;
  while (value >= 1024 && index < BYTE_UNITS.length - 1) {
    value /= 1024;
    index += 1;
  }

  const formatted =
    index === 0 ? String(value) : numberFormatter(locale).format(Math.round(value * 10) / 10);

  return `${formatted} ${unit(locale, BYTE_UNITS[index] ?? "byte")}`;
}

/**
 * Shows the first twelve characters of a digest, dropping an optional image
 * prefix and algorithm (`alpine@sha256:...`, `sha256:...`).
 */
export function shortDigest(digest: string | null | undefined): string {
  if (digest === null || digest === undefined) {
    return PLACEHOLDER;
  }

  let hash = digest.trim();
  if (hash === "") {
    return PLACEHOLDER;
  }

  const atIndex = hash.lastIndexOf("@");
  if (atIndex !== -1) {
    hash = hash.slice(atIndex + 1);
  }
  if (/^sha(?:256|512):/i.test(hash)) {
    hash = hash.slice(hash.indexOf(":") + 1);
  }

  return hash.slice(0, 12);
}
