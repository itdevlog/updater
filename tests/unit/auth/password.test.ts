import { describe, expect, it } from "vitest";
import { verifyPassword } from "@/lib/auth/password";

describe("verifyPassword", () => {
  it("accepts the matching password and rejects a wrong one", () => {
    expect(verifyPassword("correct horse", "correct horse")).toBe(true);
    expect(verifyPassword("wrong", "correct horse")).toBe(false);
  });

  it("rejects values of different lengths without throwing", () => {
    expect(verifyPassword("", "correct horse battery staple")).toBe(false);
    expect(verifyPassword("correct horse battery staple!", "correct horse")).toBe(false);
  });

  it("compares UTF-8 input exactly", () => {
    expect(verifyPassword("пароль-на-русском", "пароль-на-русском")).toBe(true);
    expect(verifyPassword("пароль-на-русском", "пароль-на-русскoм")).toBe(false);
  });
});
