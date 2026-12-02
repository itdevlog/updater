import type { Database } from "@/lib/db/client";
import { settings } from "@/lib/db/schema";
import { DEFAULT_SETTINGS, settingsSchema, type Settings } from "@/lib/domain/settings";
import { UpdaterError } from "@/lib/errors";

export { DEFAULT_SETTINGS, settingsSchema };
export type { Settings };

function parseSettings(input: unknown): Settings {
  const result = settingsSchema.safeParse(input);

  if (!result.success) {
    throw new UpdaterError("VALIDATION_ERROR", `Invalid settings: ${result.error.message}`, {
      cause: result.error,
    });
  }

  return result.data;
}

export function getSettings(db: Database): Settings {
  const overrides: Record<string, unknown> = {};

  for (const row of db.select().from(settings).all()) {
    try {
      overrides[row.key] = JSON.parse(row.value);
    } catch (cause) {
      throw new UpdaterError("VALIDATION_ERROR", `Invalid JSON for setting "${row.key}"`, {
        cause,
      });
    }
  }

  return parseSettings({
    ...DEFAULT_SETTINGS,
    scanRoots: [...DEFAULT_SETTINGS.scanRoots],
    ...overrides,
  });
}

export function updateSettings(db: Database, patch: Partial<Settings>): Settings {
  const entries = Object.entries(patch).filter(
    ([key, value]) => value !== undefined && Object.hasOwn(settingsSchema.shape, key),
  );
  const next = parseSettings({
    ...getSettings(db),
    ...Object.fromEntries(entries),
  });

  if (entries.length > 0) {
    const now = Date.now();
    db.transaction((tx) => {
      for (const [key, value] of entries) {
        const serialized = JSON.stringify(value);
        tx.insert(settings)
          .values({ key, value: serialized, updatedAt: now })
          .onConflictDoUpdate({
            target: settings.key,
            set: { value: serialized, updatedAt: now },
          })
          .run();
      }
    });
  }

  return next;
}
