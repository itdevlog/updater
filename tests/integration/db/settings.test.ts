import { describe, expect, it } from "vitest";

import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import { getSettings, updateSettings } from "@/lib/db/repositories/settings";

import { createTestDb } from "../../helpers/db";

describe("settings repository", () => {
  it("returns defaults when nothing is stored", () => {
    const db = createTestDb();

    expect(getSettings(db)).toEqual(DEFAULT_SETTINGS);
    expect(getSettings(db).globalConcurrency).toBe(3);
    expect(getSettings(db).locale).toBe("ru");
  });

  it("merges and persists partial updates", () => {
    const db = createTestDb();

    expect(updateSettings(db, { globalConcurrency: 5 }).globalConcurrency).toBe(5);
    expect(getSettings(db).globalConcurrency).toBe(5);
    expect(getSettings(db).checkIntervalHours).toBe(DEFAULT_SETTINGS.checkIntervalHours);
    expect(getSettings(db).scanRoots).toEqual(DEFAULT_SETTINGS.scanRoots);

    updateSettings(db, { scanRoots: ["/srv"], locale: "en" });
    expect(getSettings(db).scanRoots).toEqual(["/srv"]);
    expect(getSettings(db).locale).toBe("en");
    expect(getSettings(db).globalConcurrency).toBe(5);
  });

  it("rejects invalid values without changing stored settings", () => {
    const db = createTestDb();

    expect(() => updateSettings(db, { globalConcurrency: 0 })).toThrow();
    expect(() => updateSettings(db, { checkIntervalHours: -1 })).toThrow();
    expect(getSettings(db)).toEqual(DEFAULT_SETTINGS);
  });
});
