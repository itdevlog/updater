import { describe, expect, it } from "vitest";

import { shouldSyncLocale } from "@/lib/i18n/locale-sync";

describe("shouldSyncLocale", () => {
  it("syncs when the saved locale differs from the previously stored locale", () => {
    expect(shouldSyncLocale("ru", "en")).toBe(true);
    expect(shouldSyncLocale("en", "ru")).toBe(true);
  });

  it("does not touch the cookie when the locale did not change", () => {
    expect(shouldSyncLocale("ru", "ru")).toBe(false);
    expect(shouldSyncLocale("en", "en")).toBe(false);
  });
});
