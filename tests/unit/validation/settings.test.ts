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

  it("converts scan network textarea lines with a default port of 22", () => {
    const parsed = settingsFormSchema.parse({
      ...DEFAULT_SETTINGS,
      scanNetworks: "\n192.168.1.42/24\n  10.10.0.0/24 2222  \n\t169.254.1.1/32\t\n",
    });

    expect(parsed.scanNetworks).toEqual([
      { cidr: "192.168.1.0/24", port: 22 },
      { cidr: "10.10.0.0/24", port: 2222 },
      { cidr: "169.254.1.1/32", port: 22 },
    ]);
  });

  it("normalizes an array of scan networks sent as JSON", () => {
    const parsed = settingsFormSchema.parse({
      ...DEFAULT_SETTINGS,
      scanNetworks: [{ cidr: "192.168.1.99/24", port: 22 }],
    });

    expect(parsed.scanNetworks).toEqual([{ cidr: "192.168.1.0/24", port: 22 }]);
  });

  it("treats an empty scan network textarea as no networks", () => {
    const parsed = settingsFormSchema.parse({ ...DEFAULT_SETTINGS, scanNetworks: "\n \n" });

    expect(parsed.scanNetworks).toEqual([]);
  });

  it.each([
    ["a too-wide network", "192.168.1.0/23 22"],
    ["a public network", "8.8.8.0/24 22"],
    ["IPv6", "::1/128 22"],
    ["an invalid port", "192.168.1.0/24 0"],
    ["a non-numeric port", "192.168.1.0/24 ssh"],
    ["too many columns", "192.168.1.0/24 22 extra"],
    ["duplicate normalized entries", "192.168.1.1/24 22\n192.168.1.2/24 22"],
    [
      "more than eight entries",
      Array.from({ length: 9 }, (_, index) => `192.168.${index}.0/24 22`).join("\n"),
    ],
  ])("rejects scan network text with %s", (_label, scanNetworks) => {
    expect(settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, scanNetworks }).success).toBe(false);
  });

  it("accepts scan networks in a partial settings patch", () => {
    expect(settingsPatchSchema.parse({ scanNetworks: "192.168.1.42/24" })).toEqual({
      scanNetworks: [{ cidr: "192.168.1.0/24", port: 22 }],
    });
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
