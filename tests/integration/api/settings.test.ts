import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => state.db,
  };
});

import { GET as GET_SETTINGS, PATCH as PATCH_SETTINGS } from "@/app/api/settings/route";
import type { Database } from "@/lib/db/client";
import { getSettings } from "@/lib/db/repositories/settings";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";

import { createTestDb } from "../../helpers/db";

const ORIGIN = "http://updater.local";

function db(): Database {
  return state.db as Database;
}

function request(method: "PATCH", body?: unknown, origin: string | null = ORIGIN): Request {
  const headers: Record<string, string> = {
    host: "updater.local",
    "content-type": "application/json",
  };
  if (origin !== null) {
    headers.origin = origin;
  }

  return new Request(`${ORIGIN}/api/settings`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  state.db = createTestDb();
});

describe("/api/settings", () => {
  it("returns the merged settings", async () => {
    const response = await GET_SETTINGS();
    const body = (await response.json()) as unknown;

    expect(response.status).toBe(200);
    expect(body).toEqual(DEFAULT_SETTINGS);
  });

  it("persists a valid patch and returns the merged settings", async () => {
    const response = await PATCH_SETTINGS(
      request("PATCH", { globalConcurrency: 7, locale: "en", scanRoots: ["/srv/app"] }),
    );
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      globalConcurrency: 7,
      locale: "en",
      scanRoots: ["/srv/app"],
      checkIntervalHours: DEFAULT_SETTINGS.checkIntervalHours,
    });
    expect(getSettings(db())).toMatchObject({
      globalConcurrency: 7,
      locale: "en",
      scanRoots: ["/srv/app"],
    });
  });

  it("rejects out-of-range values without changing stored settings", async () => {
    for (const patch of [
      { globalConcurrency: 11 },
      { checkIntervalHours: 0 },
      { scanMaxDepth: 9 },
      { scanRoots: ["relative/path"] },
      { logMaxBytes: 1024 },
      { timezone: "Mars/Olympus" },
    ]) {
      const response = await PATCH_SETTINGS(request("PATCH", patch));
      expect(response.status, JSON.stringify(patch)).toBe(400);
    }

    expect(getSettings(db())).toEqual(DEFAULT_SETTINGS);
  });

  it("rejects an empty patch and malformed JSON", async () => {
    const empty = await PATCH_SETTINGS(request("PATCH", {}));
    expect(empty.status).toBe(400);

    const malformed = await PATCH_SETTINGS(
      new Request(`${ORIGIN}/api/settings`, {
        method: "PATCH",
        headers: { host: "updater.local", origin: ORIGIN, "content-type": "application/json" },
        body: "{not json",
      }),
    );
    expect(malformed.status).toBe(400);
  });

  it("rejects cross-origin patches", async () => {
    const response = await PATCH_SETTINGS(
      request("PATCH", { globalConcurrency: 7 }, "http://evil.example"),
    );

    expect(response.status).toBe(403);
    expect(getSettings(db()).globalConcurrency).toBe(DEFAULT_SETTINGS.globalConcurrency);
  });
});
