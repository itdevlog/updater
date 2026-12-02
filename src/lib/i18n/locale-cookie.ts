import { cookies } from "next/headers";
import { loadEnv } from "@/lib/config/env";
import { LOCALE_COOKIE, type Locale } from "./config";

export const LOCALE_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

/**
 * Persists the explicit locale cookie. `getLocale` gives this cookie precedence
 * over the durable settings value, so changing locale through either the
 * settings form or the dedicated action takes effect on the next request.
 */
export async function setLocaleCookie(locale: Locale): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(LOCALE_COOKIE, locale, {
    httpOnly: false,
    maxAge: LOCALE_COOKIE_MAX_AGE,
    path: "/",
    sameSite: "lax",
    secure: loadEnv().cookieSecure,
  });
}
