import { formatDate, type Locale } from "@/lib/i18n/config";

const DURATION_UNITS: Record<Locale, readonly [string, string, string, string]> = {
  ru: ["д", "ч", "м", "с"],
  en: ["d", "h", "m", "s"],
};

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"] as const;

/**
 * Human-readable duration using locale-specific short units. The exact brief
 * value is preserved: `formatDuration(65_000)` → `1м 5с`.
 */
export function formatDuration(milliseconds: number, locale: Locale = "ru"): string {
  const units = DURATION_UNITS[locale] ?? DURATION_UNITS.ru;
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1_000));

  if (totalSeconds === 0) {
    return `0${units[3]}`;
  }

  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];

  if (days > 0) parts.push(`${days}${units[0]}`);
  if (hours > 0) parts.push(`${hours}${units[1]}`);
  if (minutes > 0) parts.push(`${minutes}${units[2]}`);
  if (seconds > 0) parts.push(`${seconds}${units[3]}`);

  return parts.join(" ");
}

/** Locale- and timezone-aware date/time with a dash for an unknown timestamp. */
export function formatDateTime(
  value: Date | number | string | null | undefined,
  locale: Locale = "ru",
  timezone = "UTC",
): string {
  if (value === null || value === undefined) {
    return "—";
  }

  return formatDate(value, locale, timezone);
}

/** Byte sizes use Intl number formatting and conventional binary units. */
export function formatBytes(bytes: number, locale: Locale = "ru"): string {
  const safe = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  let value = safe;
  let unit = 0;

  while (value >= 1_024 && unit < BYTE_UNITS.length - 1) {
    value /= 1_024;
    unit += 1;
  }

  const formatted = new Intl.NumberFormat(locale, {
    maximumFractionDigits: value >= 10 || unit === 0 ? 0 : 1,
  }).format(value);

  return `${formatted} ${BYTE_UNITS[unit]}`;
}

/** Shortens long image/digest identifiers while leaving short values intact. */
export function shortDigest(digest: string | null | undefined, length = 12): string {
  const value = digest?.trim() ?? "";

  if (value.length === 0) {
    return "—";
  }
  if (value.length <= length) {
    return value;
  }

  return `${value.slice(0, length)}…`;
}
