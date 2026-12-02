import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, settingsSchema } from "@/lib/domain/settings";
import { getSettings, updateSettings } from "@/lib/db/repositories/settings";
import { settings } from "@/lib/db/schema";
import { createTestDb } from "../../helpers/db";

const NOW = 1_700_000_000_000;

describe("settings repository", () => {
  const databases: ReturnType<typeof createTestDb>[] = [];

  afterEach(() => {
    for (const db of databases.splice(0)) {
      db.$client.close();
    }
  });

  function db() {
    const database = createTestDb();
    databases.push(database);
    return database;
  }

  it("returns the documented defaults when no settings are stored", () => {
    const database = db();

    expect(getSettings(database)).toEqual({
      checkIntervalHours: 6,
      globalConcurrency: 3,
      scanRoots: ["/opt", "/srv", "/home"],
      scanMaxDepth: 4,
      jobLogRetentionDays: 30,
      jobRetentionDays: 90,
      checkRetentionDays: 90,
      logMaxBytes: 10485760,
      locale: "ru",
      timezone: "UTC",
      scanNetworks: [],
    });
    expect(getSettings(database)).toEqual(DEFAULT_SETTINGS);
    expect(database.select().from(settings).all()).toHaveLength(0);
  });

  it("merges a partial update over defaults and persists JSON strings", () => {
    const database = db();

    const updated = updateSettings(database, { globalConcurrency: 5, locale: "en" });

    expect(updated).toEqual({
      ...DEFAULT_SETTINGS,
      globalConcurrency: 5,
      locale: "en",
    });
    expect(getSettings(database).globalConcurrency).toBe(5);

    const rows = database.select().from(settings).all();
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "globalConcurrency", value: "5" }),
        expect.objectContaining({ key: "locale", value: '"en"' }),
      ]),
    );
    for (const row of rows) {
      expect(row.updatedAt).toBeGreaterThanOrEqual(NOW - 60_000);
      expect(typeof row.updatedAt).toBe("number");
    }
  });

  it("accumulates successful updates and returns the full merged settings", () => {
    const database = db();

    updateSettings(database, { globalConcurrency: 4 });
    updateSettings(database, { scanRoots: ["/data"], scanMaxDepth: 2 });
    const result = updateSettings(database, { checkIntervalHours: 12 });

    expect(result).toMatchObject({
      globalConcurrency: 4,
      scanRoots: ["/data"],
      scanMaxDepth: 2,
      checkIntervalHours: 12,
      jobLogRetentionDays: 30,
    });
    expect(database.select().from(settings).all()).toHaveLength(4);
  });

  it("merges raw stored JSON over defaults", () => {
    const database = db();

    database
      .insert(settings)
      .values([
        { key: "globalConcurrency", value: "7", updatedAt: NOW },
        { key: "scanRoots", value: '["/data","/apps"]', updatedAt: NOW },
        { key: "unknownFutureKey", value: '"ignored"', updatedAt: NOW },
      ])
      .run();

    const result = getSettings(database);
    expect(result.globalConcurrency).toBe(7);
    expect(result.scanRoots).toEqual(["/data", "/apps"]);
    expect(result).not.toHaveProperty("unknownFutureKey");
    expect(result.checkIntervalHours).toBe(6);
  });

  it("does not mutate stored settings when the defaults object is reused", () => {
    const database = db();

    const first = getSettings(database);
    first.scanRoots.push("/mutated");

    expect(getSettings(database).scanRoots).toEqual(["/opt", "/srv", "/home"]);
    expect(DEFAULT_SETTINGS.scanRoots).toEqual(["/opt", "/srv", "/home"]);
  });

  it.each([
    ["globalConcurrency", 0],
    ["checkIntervalHours", -1],
    ["scanMaxDepth", 0],
    ["logMaxBytes", 0],
    ["jobLogRetentionDays", 0],
    ["jobRetentionDays", 0],
    ["checkRetentionDays", 0],
    ["scanRoots", "not-an-array"],
    ["scanRoots", [""]],
    ["locale", "de"],
    ["timezone", "Mars/Olympus"],
  ])("rejects an invalid %s value", (key, value) => {
    const database = db();

    expect(() => updateSettings(database, { [key]: value } as never)).toThrow();
    expect(database.select().from(settings).all()).toHaveLength(0);
  });

  it("throws VALIDATION_ERROR for corrupt JSON in a stored setting", () => {
    const database = db();
    database
      .insert(settings)
      .values({ key: "globalConcurrency", value: "not-json", updatedAt: NOW })
      .run();

    expect(() => getSettings(database)).toThrow(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
  });

  it("throws VALIDATION_ERROR for a stored value that fails the schema", () => {
    const database = db();
    database
      .insert(settings)
      .values({ key: "globalConcurrency", value: "0", updatedAt: NOW })
      .run();

    expect(() => getSettings(database)).toThrow(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
  });

  it("treats an empty patch as a no-op and returns current settings", () => {
    const database = db();

    expect(updateSettings(database, {})).toEqual(DEFAULT_SETTINGS);
    expect(database.select().from(settings).all()).toHaveLength(0);
  });

  it("exposes a schema that accepts the defaults", () => {
    expect(settingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
    expect(() => settingsSchema.parse({ ...DEFAULT_SETTINGS, globalConcurrency: 0 })).toThrow();
  });
});
