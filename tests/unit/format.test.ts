import { describe, expect, it } from "vitest";

import { formatBytes, formatDateTime, formatDuration, shortDigest } from "@/lib/format";

describe("formatDuration", () => {
  it("uses the compact Russian units required by the server header", () => {
    expect(formatDuration(65_000)).toBe("1м 5с");
    expect(formatDuration(0)).toBe("0с");
    expect(formatDuration(59_000)).toBe("59с");
    expect(formatDuration(60_000)).toBe("1м");
    expect(formatDuration(3_600_000)).toBe("1ч");
    expect(formatDuration(90_061_000)).toBe("1д 1ч 1м");
    expect(formatDuration(500)).toBe("500мс");
  });

  it("localizes units for English", () => {
    expect(formatDuration(65_000, "en")).toBe("1m 5s");
    expect(formatDuration(500, "en")).toBe("500ms");
  });

  it("returns a placeholder for non-finite input", () => {
    expect(formatDuration(Number.NaN)).toBe("—");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

describe("formatBytes", () => {
  it("formats binary units with the locale decimal separator", () => {
    expect(formatBytes(0)).toBe("0 Б");
    expect(formatBytes(1023)).toBe("1023 Б");
    expect(formatBytes(1024)).toBe("1 КБ");
    expect(formatBytes(1_536)).toBe("1,5 КБ");
    expect(formatBytes(1_536, "en")).toBe("1.5 KB");
    expect(formatBytes(1024 ** 2)).toBe("1 МБ");
  });

  it("returns a placeholder for invalid input", () => {
    expect(formatBytes(-1)).toBe("—");
    expect(formatBytes(Number.NaN)).toBe("—");
  });
});

describe("shortDigest", () => {
  it("strips the algorithm and image prefix and truncates to twelve characters", () => {
    expect(shortDigest(`sha256:${"a".repeat(64)}`)).toBe("aaaaaaaaaaaa");
    expect(shortDigest(`alpine@sha256:${"0123456789ab".repeat(5)}`)).toBe("0123456789ab");
    expect(shortDigest("abcdef")).toBe("abcdef");
  });

  it("returns a placeholder for missing values", () => {
    expect(shortDigest(null)).toBe("—");
    expect(shortDigest("  ")).toBe("—");
  });
});

describe("formatDateTime", () => {
  it("formats timestamps in UTC and handles missing values", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime(Number.NaN)).toBe("—");
    expect(formatDateTime(0, "en")).toContain("1970");
    expect(formatDateTime(0, "ru")).toContain("1970");
  });

  it("uses the provided IANA timezone", () => {
    const timestamp = Date.UTC(2024, 0, 1, 2, 0);

    const utc = formatDateTime(timestamp, "en", "UTC");
    const newYork = formatDateTime(timestamp, "en", "America/New_York");

    expect(utc).toContain("Jan 1");
    expect(newYork).toContain("Dec 31");
    expect(newYork).not.toBe(utc);
  });
});
