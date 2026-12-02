import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const scanMock = vi.hoisted(() => ({
  calls: [] as Array<{ target: unknown; options: unknown }>,
  implementation: null as null | ((target: unknown, options: unknown) => Promise<unknown>),
}));

vi.mock("@/lib/network/scan", () => ({
  scanNetwork: async (target: unknown, options: unknown) => {
    scanMock.calls.push({ target, options });
    if (scanMock.implementation === null) {
      throw new Error("scanNetwork mock was not configured");
    }
    return scanMock.implementation(target, options);
  },
}));

import { POST as scanRoute } from "@/app/api/network/scan/route";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { getSettings, updateSettings } from "@/lib/db/repositories/settings";
import { settings } from "@/lib/db/schema";
import { UpdaterError } from "@/lib/errors";
import { resetScanGateForTests } from "@/lib/network/scan-policy";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";
const TARGET = { cidr: "127.0.0.1/32", port: 22 };

let dataDir: string;
let db: Database;
let token: string;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-network-scan-policy-"));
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
  updateSettings(db, { scanNetworks: [TARGET] });
  resetScanGateForTests();
  mutationRateLimiter.reset("admin:local");
  scanMock.calls.length = 0;
  scanMock.implementation = null;
});

function scanRequest(signal?: AbortSignal): NextRequest {
  const headers = new Headers({
    "content-type": "application/json",
    cookie: `${SESSION_COOKIE}=${token}`,
    origin: BASE_URL,
  });

  return new NextRequest(`${BASE_URL}/api/network/scan`, {
    method: "POST",
    headers,
    body: JSON.stringify(TARGET),
    signal,
  });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((next) => {
    resolve = next;
  });

  return { promise, resolve };
}

describe("POST /api/network/scan policy", () => {
  it("rejects a concurrent request without starting a second scan", async () => {
    const release = deferred();
    scanMock.implementation = async () => {
      await release.promise;
      return { hosts: ["127.0.0.1"], scanned: 1, durationMs: 4 };
    };

    const first = scanRoute(scanRequest());
    await vi.waitFor(() => {
      expect(scanMock.calls).toHaveLength(1);
    });

    const second = await scanRoute(scanRequest());
    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({ error: { code: "RATE_LIMITED" } });
    expect(scanMock.calls).toHaveLength(1);

    release.resolve();
    const firstResponse = await first;
    expect(firstResponse.status).toBe(200);
    expect(await firstResponse.json()).toMatchObject({
      ...TARGET,
      hosts: ["127.0.0.1"],
      scanned: 1,
    });
  });

  it("applies the cooldown after completion and does not persist results", async () => {
    scanMock.implementation = async () => ({
      hosts: ["127.0.0.1"],
      scanned: 1,
      durationMs: 3,
    });

    expect((await scanRoute(scanRequest())).status).toBe(200);
    const afterFirst = getSettings(db);

    const second = await scanRoute(scanRequest());
    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({ error: { code: "RATE_LIMITED" } });
    expect(scanMock.calls).toHaveLength(1);
    expect(getSettings(db)).toEqual(afterFirst);
  });

  it("forwards the request abort signal to the scan engine", async () => {
    const controller = new AbortController();
    scanMock.implementation = async (_target, options) => {
      const signal = (options as { signal?: AbortSignal }).signal;
      expect(signal?.aborted).toBe(true);
      throw new UpdaterError("COMMAND_TIMEOUT", "Network scan was cancelled");
    };
    controller.abort();

    const response = await scanRoute(scanRequest(controller.signal));

    expect(response.status).toBe(504);
    expect(await response.json()).toMatchObject({ error: { code: "COMMAND_TIMEOUT" } });
    expect(scanMock.calls).toHaveLength(1);
  });
});
