import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE, createSessionToken } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/db/repositories/settings";
import { settings } from "@/lib/db/schema";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");

const state = vi.hoisted(() => ({
  headers: null as Headers | null,
  cookieSet: vi.fn(),
  cookiesCalls: 0,
}));

vi.mock("next/headers", () => ({
  headers: async () => {
    if (state.headers === null) {
      throw new Error("Test headers were not configured");
    }
    return state.headers;
  },
  cookies: async () => {
    state.cookiesCalls += 1;
    return { set: state.cookieSet };
  },
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import { setLocaleAction } from "@/lib/i18n/actions";

let dataDir: string;

beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-locale-action-"));
  process.env.ADMIN_PASSWORD = "admin-password-123";
  process.env.SESSION_SECRET = SECRET;
  process.env.DATABASE_PATH = path.join(dataDir, "updater.db");
  process.env.KEYS_DIR = path.join(dataDir, "keys");
  process.env.MIGRATIONS_DIR = MIGRATIONS_DIR;
  process.env.COOKIE_SECURE = "false";
});

beforeEach(() => {
  state.headers = new Headers();
  state.cookiesCalls = 0;
  state.cookieSet.mockClear();
  getDb().delete(settings).run();
});

afterAll(() => {
  try {
    getDb().$client.close();
  } catch {
    // The shared connection may already be closed by a failing test.
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("setLocaleAction", () => {
  it("rejects an unauthenticated invocation without DB or cookie mutation", async () => {
    const database = getDb();

    await expect(setLocaleAction("en")).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      message: "Authentication required",
    });

    expect(database.select().from(settings).all()).toEqual([]);
    expect(getSettings(database).locale).toBe("ru");
    expect(state.cookiesCalls).toBe(0);
    expect(state.cookieSet).not.toHaveBeenCalled();
  });

  it("rejects a forged session token through the real session verifier", async () => {
    state.headers = new Headers({ cookie: `${SESSION_COOKIE}=not-a-valid-token` });

    await expect(setLocaleAction("en")).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      message: "Authentication required",
    });

    expect(getDb().select().from(settings).all()).toEqual([]);
    expect(state.cookieSet).not.toHaveBeenCalled();
  });

  it("persists the locale and sets the cookie for an authenticated invocation", async () => {
    const token = await createSessionToken(SECRET);
    state.headers = new Headers({ cookie: `${SESSION_COOKIE}=${token}` });

    await setLocaleAction("en");

    const database = getDb();
    expect(getSettings(database).locale).toBe("en");
    expect(database.select().from(settings).all()).toEqual([
      expect.objectContaining({ key: "locale", value: '"en"' }),
    ]);
    expect(state.cookieSet).toHaveBeenCalledTimes(1);
    expect(state.cookieSet).toHaveBeenCalledWith(
      "updater_locale",
      "en",
      expect.objectContaining({
        httpOnly: false,
        path: "/",
        sameSite: "lax",
        secure: false,
      }),
    );
  });
});
