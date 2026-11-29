import type { Locale } from "./config";

/**
 * The locale cookie outranks stored settings, so saving a changed locale must
 * also rewrite the cookie. Comparing the saved value with the previously stored
 * locale (not with the echo of the value just submitted) makes the check
 * meaningful even when a cookie already exists.
 */
export function shouldSyncLocale(previousLocale: Locale, savedLocale: Locale): boolean {
  return savedLocale !== previousLocale;
}
