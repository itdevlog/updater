import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getSettingsRoute, PATCH as patchSettingsRoute } from "@/app/api/settings/route";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { getSettings, updateSettings } from "@/lib/db/repositories/settings";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import { getLocale } from "@/lib/i18n/server";
import { settings } from "@/lib/db/schema";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";

const cookieState = vi.hoisted(() => ({
  store: new Map<string, string>(),
  set: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieState.store.has(name) ? { name, value: cookieState.store.get(name) } : undefined,
    set: (name: string, value: string, options: unknown) => {
      cookieState.store.set(name, value);
      cookieState.set(name, value, options);
    },
  }),
}));

let dataDir: string;
let db: Database;
let token: string;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-settings-api-"));
  const keysDir = path.join(dataDir, "keys");
  fs.mkdirSync(keysDir, { mode: 0o700 });

  process.env.ADMIN_PASSWORD = "admin-password-123";
  process.env.SESSION_SECRET = SECRET;
  process.env.DATABASE_PATH = path.join(dataDir, "updater.db");
  process.env.KEYS_DIR = keysDir;
  process.env.MIGRATIONS_DIR = MIGRATIONS_DIR;
  process.env.TRUST_PROXY = "false";
  process.env.COOKIE_SECURE = "false";

  db = getDb();
  token = await createSessionToken(SECRET);
});

afterAll(() => {
  try {
    db.$client.close();
  } catch {
    // The shared connection may already be closed by a failing test.
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  db.delete(settings).run();
  cookieState.store.clear();
  cookieState.set.mockClear();
});

function request(
  pathname: string,
  init: ConstructorParameters<typeof NextRequest>[1] = {},
  authenticated = true,
): NextRequest {
  const headers = new Headers(init.headers);

  if (authenticated) {
    headers.set("cookie", `${SESSION_COOKIE}=${token}`);
  }
  if (init.method !== undefined && init.method !== "GET" && !headers.has("origin")) {
    headers.set("origin", BASE_URL);
  }

  return new NextRequest(`${BASE_URL}${pathname}`, { ...init, headers });
}

function patchRequest(body: unknown, authenticated = true, origin = BASE_URL): NextRequest {
  return request(
    "/api/settings",
    {
      method: "PATCH",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify(body),
    },
    authenticated,
  );
}

describe("settings API", () => {
  it("returns the current settings", async () => {
    const response = await getSettingsRoute(request("/api/settings"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(DEFAULT_SETTINGS);
  });

  it("patches settings and reflects them immediately on the next read", async () => {
    const response = await patchSettingsRoute(
      patchRequest({
        globalConcurrency: 5,
        scanRoots: ["/data"],
        locale: "en",
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      globalConcurrency: 5,
      scanRoots: ["/data"],
      locale: "en",
      checkIntervalHours: 6,
    });
    expect(getSettings(db)).toMatchObject({
      globalConcurrency: 5,
      scanRoots: ["/data"],
      locale: "en",
    });

    const read = await getSettingsRoute(request("/api/settings"));
    expect(await read.json()).toMatchObject({ globalConcurrency: 5, scanRoots: ["/data"] });
  });

  it("accepts the numeric strings produced by an HTML form", async () => {
    const response = await patchSettingsRoute(
      patchRequest({ checkIntervalHours: "8", globalConcurrency: "4" }),
    );

    expect(response.status).toBe(200);
    expect(getSettings(db)).toMatchObject({ checkIntervalHours: 8, globalConcurrency: 4 });
  });

  it("persists every settings field", async () => {
    const all = {
      checkIntervalHours: 12,
      globalConcurrency: 7,
      scanRoots: ["/opt/apps", "/srv/data"],
      scanMaxDepth: 8,
      jobLogRetentionDays: 14,
      jobRetentionDays: 60,
      checkRetentionDays: 45,
      logMaxBytes: 2_048,
      locale: "en",
      timezone: "Europe/Moscow",
      scanNetworks: [{ cidr: "192.168.1.0/24", port: 22 }],
    };

    const response = await patchSettingsRoute(patchRequest(all));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(all);
    expect(getSettings(db)).toEqual(all);
    expect(await (await getSettingsRoute(request("/api/settings"))).json()).toEqual(all);
  });

  it("normalizes and persists scan networks from form text", async () => {
    const response = await patchSettingsRoute(
      patchRequest({ scanNetworks: "192.168.1.42/24\n\n10.10.0.0/24 2222\n169.254.0.0/24" }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      scanNetworks: [
        { cidr: "192.168.1.0/24", port: 22 },
        { cidr: "10.10.0.0/24", port: 2222 },
        { cidr: "169.254.0.0/24", port: 22 },
      ],
    });
    expect(getSettings(db).scanNetworks).toEqual([
      { cidr: "192.168.1.0/24", port: 22 },
      { cidr: "10.10.0.0/24", port: 2222 },
      { cidr: "169.254.0.0/24", port: 22 },
    ]);

    const read = await getSettingsRoute(request("/api/settings"));
    expect(await read.json()).toMatchObject({
      scanNetworks: [
        { cidr: "192.168.1.0/24", port: 22 },
        { cidr: "10.10.0.0/24", port: 2222 },
        { cidr: "169.254.0.0/24", port: 22 },
      ],
    });
  });

  it.each([
    ["a public range", [{ cidr: "8.8.8.0/24", port: 22 }]],
    ["a network wider than /24", [{ cidr: "192.168.0.0/23", port: 22 }]],
    ["an invalid port", [{ cidr: "192.168.0.0/24", port: 0 }]],
    [
      "duplicate normalized pairs",
      [
        { cidr: "192.168.1.1/24", port: 22 },
        { cidr: "192.168.1.2/24", port: 22 },
      ],
    ],
    [
      "more than eight networks",
      Array.from({ length: 9 }, (_, index) => ({ cidr: `192.168.${index}.0/24`, port: 22 })),
    ],
  ])("rejects invalid scan networks atomically: %s", async (_label, scanNetworks) => {
    const response = await patchSettingsRoute(patchRequest({ globalConcurrency: 9, scanNetworks }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    expect(getSettings(db)).toEqual(DEFAULT_SETTINGS);
  });

  it("sets the locale cookie on PATCH and wins over a stale cookie immediately", async () => {
    updateSettings(db, { locale: "en" });
    cookieState.store.set("updater_locale", "ru");
    expect(await getLocale(db)).toBe("ru");

    const response = await patchSettingsRoute(patchRequest({ locale: "en" }));

    expect(response.status).toBe(200);
    expect(cookieState.store.get("updater_locale")).toBe("en");
    expect(cookieState.set).toHaveBeenCalledWith(
      "updater_locale",
      "en",
      expect.objectContaining({
        httpOnly: false,
        path: "/",
        sameSite: "lax",
        secure: false,
        maxAge: expect.any(Number),
      }),
    );
    expect(await getLocale(db)).toBe("en");
  });

  it("leaves the locale cookie untouched for non-locale settings", async () => {
    const response = await patchSettingsRoute(patchRequest({ globalConcurrency: 2 }));

    expect(response.status).toBe(200);
    expect(cookieState.set).not.toHaveBeenCalled();
    expect(cookieState.store.has("updater_locale")).toBe(false);
  });

  it("rejects invalid and unknown fields without changing stored settings", async () => {
    const invalid = await patchSettingsRoute(patchRequest({ globalConcurrency: 0 }));
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get("cache-control")).toBe("no-store");

    const unknown = await patchSettingsRoute(patchRequest({ autoApply: true }));
    expect(unknown.status).toBe(400);

    expect(getSettings(db)).toEqual(DEFAULT_SETTINGS);
  });

  it("requires authentication and a same-origin mutation", async () => {
    expect((await getSettingsRoute(request("/api/settings", {}, false))).status).toBe(401);
    expect((await patchSettingsRoute(patchRequest({}, false))).status).toBe(401);
    expect(
      (
        await patchSettingsRoute(
          patchRequest({ globalConcurrency: 2 }, true, "https://evil.example"),
        )
      ).status,
    ).toBe(403);
    expect(getSettings(db)).toEqual(DEFAULT_SETTINGS);
  });
});
