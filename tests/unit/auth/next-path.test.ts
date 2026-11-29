import { describe, expect, it } from "vitest";

import { safeNextPath } from "@/lib/auth/next-path";

describe("safeNextPath", () => {
  it.each([
    "/..//evil.com",
    "/%2e%2e//evil.com",
    "/.//evil.com",
    "//evil.com",
    "/\\evil.com",
    "https://evil.com",
    "javascript:alert(1)",
    "not-a-path",
    "",
  ])("rejects unsafe destination %s", (value) => {
    expect(safeNextPath(value)).toBe("/");
  });

  it("keeps a valid internal path with query and hash", () => {
    expect(safeNextPath("/servers/3?tab=updates#top")).toBe("/servers/3?tab=updates#top");
    expect(safeNextPath("/services")).toBe("/services");
    expect(safeNextPath("/")).toBe("/");
  });

  it("uses the first value when search params repeat", () => {
    expect(safeNextPath(["/services", "/servers"])).toBe("/services");
  });

  it("defaults a missing destination to the dashboard", () => {
    expect(safeNextPath(undefined)).toBe("/");
  });
});
