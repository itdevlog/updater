import { DEFAULT_SETTINGS, settingsSchema, type Settings } from "@/lib/domain/settings";
import { UpdaterError } from "@/lib/errors";

import type { Database } from "../client";
import { settings } from "../schema";

/**
 * Reads all stored settings, merges them over the defaults and validates the
 * result. Missing keys (for example after an upgrade adds a new setting) fall
 * back to `DEFAULT_SETTINGS`.
 */
export function getSettings(db: Database): Settings {
  const rows = db.select().from(settings).all();
  const stored: Record<string, unknown> = {};

  for (const row of rows) {
    try {
      stored[row.key] = JSON.parse(row.value);
    } catch (cause) {
      throw new UpdaterError("INTERNAL", `Setting "${row.key}" contains invalid JSON`, {
        cause,
      });
    }
  }

  const parsed = settingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...stored });
  if (!parsed.success) {
    throw new UpdaterError("VALIDATION_ERROR", "Stored settings are invalid", {
      details: parsed.error.issues,
    });
  }

  return parsed.data;
}

/**
 * Merges `patch` into the current settings, validates the merged result and
 * persists only the patched keys as JSON. The full merged settings are
 * returned.
 */
export function updateSettings(db: Database, patch: Partial<Settings>): Settings {
  const current = getSettings(db);
  const parsed = settingsSchema.safeParse({ ...current, ...patch });
  if (!parsed.success) {
    throw new UpdaterError("VALIDATION_ERROR", "Invalid settings", {
      details: parsed.error.issues,
    });
  }

  const next = parsed.data;
  const keys = (Object.keys(patch) as Array<keyof Settings>).filter(
    (key) => key in DEFAULT_SETTINGS,
  );

  if (keys.length > 0) {
    const now = Date.now();
    db.transaction((tx) => {
      for (const key of keys) {
        const value = JSON.stringify(next[key]) ?? "null";
        tx.insert(settings)
          .values({ key, value, updatedAt: now })
          .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: now } })
          .run();
      }
    });
  }

  return next;
}
