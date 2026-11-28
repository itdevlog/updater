import { describe, expect, it } from "vitest";

import { verifyPassword } from "@/lib/auth/password";

describe("verifyPassword", () => {
  it("accepts the matching password", () => {
    expect(verifyPassword("correct horse", "correct horse")).toBe(true);
  });

  it("rejects a different password", () => {
    expect(verifyPassword("wrong", "correct horse")).toBe(false);
    expect(verifyPassword("", "correct horse")).toBe(false);
    expect(verifyPassword("correct horse ", "correct horse")).toBe(false);
  });

  it("handles very different input lengths without throwing", () => {
    expect(() => verifyPassword("a", "a".repeat(10_000))).not.toThrow();
    expect(verifyPassword("a", "a".repeat(10_000))).toBe(false);
    expect(verifyPassword("", "")).toBe(true);
  });

  it("compares unicode passwords", () => {
    expect(verifyPassword("пароль-на-русском", "пароль-на-русском")).toBe(true);
    expect(verifyPassword("пароль", "пароль-на-русском")).toBe(false);
  });
});
