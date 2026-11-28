import { describe, expect, it } from "vitest";

import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import { settingsFormSchema, settingsPatchSchema } from "@/lib/validation/settings";

const MEGABYTE = 1024 * 1024;

describe("settingsFormSchema", () => {
  it("accepts the defaults", () => {
    expect(settingsFormSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
  });

  it("enforces the check interval range of 1–168 hours", () => {
    for (const checkIntervalHours of [0, -1, 169]) {
      expect(
        settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, checkIntervalHours }).success,
        String(checkIntervalHours),
      ).toBe(false);
    }
    expect(
      settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, checkIntervalHours: 1 }).success,
    ).toBe(true);
    expect(
      settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, checkIntervalHours: 168 }).success,
    ).toBe(true);
  });

  it("enforces the concurrency range of 1–10", () => {
    for (const globalConcurrency of [0, -1, 11]) {
      expect(
        settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, globalConcurrency }).success,
        String(globalConcurrency),
      ).toBe(false);
    }
    expect(
      settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, globalConcurrency: 1 }).success,
    ).toBe(true);
    expect(
      settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, globalConcurrency: 10 }).success,
    ).toBe(true);
  });

  it("requires absolute scan roots and a depth between 1 and 8", () => {
    for (const scanRoots of [[], ["relative/path"], ["/srv/../etc"], [""]]) {
      expect(
        settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, scanRoots }).success,
        JSON.stringify(scanRoots),
      ).toBe(false);
    }
    expect(
      settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, scanRoots: ["/srv/app"] }).success,
    ).toBe(true);

    for (const scanMaxDepth of [0, 9]) {
      expect(
        settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, scanMaxDepth }).success,
        String(scanMaxDepth),
      ).toBe(false);
    }
    expect(settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, scanMaxDepth: 8 }).success).toBe(
      true,
    );
  });

  it("enforces retention between 1 and 3650 days", () => {
    for (const field of [
      "jobRetentionDays",
      "jobLogRetentionDays",
      "checkRetentionDays",
    ] as const) {
      expect(settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, [field]: 0 }).success, field).toBe(
        false,
      );
      expect(
        settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, [field]: 3_651 }).success,
        field,
      ).toBe(false);
      expect(
        settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, [field]: 3_650 }).success,
        field,
      ).toBe(true);
    }
  });

  it("enforces the log size range of 1–100 MB", () => {
    for (const logMaxBytes of [0, MEGABYTE - 1, 100 * MEGABYTE + 1]) {
      expect(
        settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, logMaxBytes }).success,
        String(logMaxBytes),
      ).toBe(false);
    }
    expect(
      settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, logMaxBytes: MEGABYTE }).success,
    ).toBe(true);
    expect(
      settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, logMaxBytes: 100 * MEGABYTE }).success,
    ).toBe(true);
  });

  it("validates the locale and the IANA timezone", () => {
    expect(settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, locale: "de" }).success).toBe(false);
    expect(
      settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, timezone: "Mars/Olympus" }).success,
    ).toBe(false);
    expect(
      settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, timezone: "Europe/Berlin" }).success,
    ).toBe(true);
  });
});

describe("settingsPatchSchema", () => {
  it("accepts a partial update", () => {
    const result = settingsPatchSchema.safeParse({ globalConcurrency: 5 });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ globalConcurrency: 5 });
    }
  });

  it("rejects an empty patch and out-of-range values", () => {
    expect(settingsPatchSchema.safeParse({}).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ globalConcurrency: 0 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ checkIntervalHours: 200 }).success).toBe(false);
  });
});
