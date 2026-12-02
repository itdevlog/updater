import { describe, expect, it } from "vitest";
import { formatBytes, formatDateTime, formatDuration, shortDigest } from "@/lib/format";

describe("formatDuration", () => {
  it("formats the brief example in Russian", () => {
    expect(formatDuration(65_000)).toBe("1м 5с");
  });

  it("formats locale-specific units without zero padding", () => {
    expect(formatDuration(65_000, "en")).toBe("1m 5s");
    expect(formatDuration(0)).toBe("0с");
    expect(formatDuration(3_600_000)).toBe("1ч");
    expect(formatDuration(3_661_000)).toBe("1ч 1м 1с");
    expect(formatDuration(90_061_000, "en")).toBe("1d 1h 1m 1s");
  });

  it("clamps negative and sub-second values", () => {
    expect(formatDuration(-5_000)).toBe("0с");
    expect(formatDuration(999)).toBe("0с");
  });
});

describe("formatDateTime", () => {
  it("uses Intl.DateTimeFormat with locale and timezone", () => {
    const value = Date.UTC(2026, 0, 1, 23, 30);

    expect(formatDateTime(value, "en", "UTC")).toBe(
      new Intl.DateTimeFormat("en", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
      }).format(value),
    );
    expect(formatDateTime(value, "en", "Europe/Moscow")).not.toBe(
      formatDateTime(value, "en", "UTC"),
    );
  });

  it("shows a dash for missing timestamps", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime(undefined, "en", "UTC")).toBe("—");
  });
});

describe("formatBytes", () => {
  it("formats byte sizes with Intl number formatting", () => {
    expect(formatBytes(0, "en")).toBe("0 B");
    expect(formatBytes(1_024, "en")).toBe("1 KB");
    expect(formatBytes(1_536, "en")).toBe("1.5 KB");
    expect(formatBytes(1_048_576, "en")).toBe("1 MB");
  });
});

describe("shortDigest", () => {
  it("shortens long digests and leaves short values intact", () => {
    expect(shortDigest(`sha256:${"a".repeat(64)}`)).toBe("sha256:aaaaa…");
    expect(shortDigest("sha256:abc")).toBe("sha256:abc");
    expect(shortDigest(null)).toBe("—");
    expect(shortDigest("")).toBe("—");
  });
});
