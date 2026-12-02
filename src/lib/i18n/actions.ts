"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { requireSession } from "@/lib/auth/require-session";
import { getDb } from "@/lib/db";
import { updateSettings } from "@/lib/db/repositories/settings";
import { isLocale, type Locale } from "./config";
import { setLocaleCookie } from "./locale-cookie";

/**
 * Persists the locale both as the explicit request cookie and as the durable
 * settings value. The cookie takes precedence so a preference change applies
 * immediately and survives even if writing settings is retried later.
 */
export async function setLocaleAction(locale: Locale): Promise<void> {
  // Server Actions are POST endpoints, so the proxy alone cannot be the auth
  // boundary for this mutation. Reuse the same session verifier as the API.
  const requestHeaders = await headers();
  await requireSession(new Request("http://updater.local/", { headers: requestHeaders }));

  if (!isLocale(locale)) {
    throw new Error("Unsupported locale");
  }

  updateSettings(getDb(), { locale });
  await setLocaleCookie(locale);
  revalidatePath("/", "layout");
}
