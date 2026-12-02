import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import { settingsFormSchema, settingsPatchSchema } from "@/lib/validation/settings";

describe("settingsFormSchema", () => {
  it("accepts the documented defaults", () => {
    expect(settingsFormSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
  });

  it("accepts HTML form strings and newline-separated scan roots", () => {
    const parsed = settingsFormSchema.parse({
      ...DEFAULT_SETTINGS,
      checkIntervalHours: "12",
      globalConcurrency: "5",
      scanRoots: "/opt\n/srv\n\n/home",
      scanMaxDepth: "6",
      jobLogRetentionDays: "14",
      jobRetentionDays: "60",
      checkRetentionDays: "45",
      logMaxBytes: "2048",
    });

    expect(parsed).toMatchObject({
      checkIntervalHours: 12,
      globalConcurrency: 5,
      scanRoots: ["/opt", "/srv", "/home"],
      scanMaxDepth: 6,
      jobLogRetentionDays: 14,
      jobRetentionDays: 60,
      checkRetentionDays: 45,
      logMaxBytes: 2048,
    });
  });

  it.each([
    ["globalConcurrency", 0],
    ["globalConcurrency", -1],
    ["checkIntervalHours", 0],
    ["scanMaxDepth", 0],
    ["jobLogRetentionDays", 0],
    ["jobRetentionDays", 0],
    ["checkRetentionDays", 0],
    ["logMaxBytes", 0],
    ["scanRoots", ""],
    ["scanRoots", [""]],
    ["locale", "de"],
    ["timezone", "Mars/Olympus"],
  ])("rejects an invalid %s", (key, value) => {
    expect(settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, [key]: value }).success).toBe(false);
  });

  it("rejects fields outside the existing settings domain", () => {
    expect(settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, autoApply: true }).success).toBe(
      false,
    );
  });
});

describe("settingsPatchSchema", () => {
  it("accepts a partial update and coerces numeric form values", () => {
    expect(settingsPatchSchema.parse({ globalConcurrency: 5 })).toEqual({
      globalConcurrency: 5,
    });
    expect(settingsPatchSchema.parse({ checkIntervalHours: "8" })).toEqual({
      checkIntervalHours: 8,
    });
  });

  it("rejects invalid partial values and unknown fields", () => {
    expect(settingsPatchSchema.safeParse({ globalConcurrency: 0 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ timezone: "Not/AZone" }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ autoApply: true }).success).toBe(false);
  });
});
