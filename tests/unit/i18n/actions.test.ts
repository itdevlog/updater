import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  set: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ set: mocks.set }),
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

import { setLocaleAction } from "@/lib/i18n/actions";
import { LOCALE_COOKIE, type Locale } from "@/lib/i18n/config";

beforeEach(() => {
  mocks.set.mockClear();
  mocks.revalidatePath.mockClear();
});

describe("setLocaleAction", () => {
  it("writes the locale cookie and revalidates the layout", async () => {
    await setLocaleAction("en");

    expect(mocks.set).toHaveBeenCalledWith(
      LOCALE_COOKIE,
      "en",
      expect.objectContaining({ path: "/", sameSite: "lax" }),
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("ignores an unsupported locale", async () => {
    await setLocaleAction("de" as Locale);

    expect(mocks.set).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
