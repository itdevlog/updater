import { cookies } from "next/headers";

import type { Database } from "@/lib/db/client";
import { getSettings } from "@/lib/db/repositories/settings";

import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale, type Locale } from "./config";

export { DEFAULT_LOCALE, LOCALE_COOKIE, LOCALES, getMessages, isLocale, t } from "./config";
export type { Locale, MessageVars, Messages } from "./config";

/**
 * Resolves the active locale: the `updater_locale` cookie wins, then the
 * locale stored in settings, then Russian. Settings failures (for example an
 * unmigrated database) fall back to the default instead of breaking the UI.
 */
export async function getLocale(db: Database): Promise<Locale> {
  const cookieStore = await cookies();
  const cookieLocale = cookieStore.get(LOCALE_COOKIE)?.value;

  if (isLocale(cookieLocale)) {
    return cookieLocale;
  }

  try {
    return getSettings(db).locale;
  } catch {
    return DEFAULT_LOCALE;
  }
}
