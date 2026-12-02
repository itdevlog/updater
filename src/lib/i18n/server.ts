import { cookies } from "next/headers";
import type { Database } from "@/lib/db/client";
import { getSettings } from "@/lib/db/repositories/settings";
import { LOCALE_COOKIE, resolveLocale, type Locale } from "./config";

/**
 * Resolves the request locale with the documented precedence:
 * `updater_locale` cookie, then the persisted settings locale, then `ru`.
 * Cookie values are validated strictly and never trusted as raw strings.
 */
export async function getLocale(db: Database): Promise<Locale> {
  const cookieStore = await cookies();
  const cookieLocale = cookieStore.get(LOCALE_COOKIE)?.value;

  return resolveLocale(cookieLocale, getSettings(db).locale);
}
