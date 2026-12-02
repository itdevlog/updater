import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as scanRoute } from "@/app/api/network/scan/route";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { updateSettings } from "@/lib/db/repositories/settings";
import { settings } from "@/lib/db/schema";
import { resetScanGateForTests } from "@/lib/network/scan-policy";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";

let dataDir: string;
let db: Database;
let token: string;
let server: net.Server;
let targetPort: number;
let connectionCount: number;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-network-scan-api-"));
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

  server = net.createServer((socket) => {
    connectionCount += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected a TCP address");
  }
  targetPort = address.port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  try {
    db.$client.close();
  } catch {
    // The shared connection may already be closed by a failing test.
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  db.delete(settings).run();
  updateSettings(db, { scanNetworks: [{ cidr: "127.0.0.1/32", port: targetPort }] });
  resetScanGateForTests();
  mutationRateLimiter.reset("admin:local");
  connectionCount = 0;
});

function scanRequest(
  body: unknown,
  options: { authenticated?: boolean; origin?: string; signal?: AbortSignal } = {},
): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (options.authenticated !== false) {
    headers.set("cookie", `${SESSION_COOKIE}=${token}`);
  }
  headers.set("origin", options.origin ?? BASE_URL);

  return new NextRequest(`${BASE_URL}/api/network/scan`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: options.signal,
  });
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe("POST /api/network/scan", () => {
  it("scans a configured local /32 and returns only discovered hosts", async () => {
    const response = await scanRoute(scanRequest({ cidr: "127.0.0.1/32", port: targetPort }));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as {
      cidr: string;
      port: number;
      hosts: string[];
      scanned: number;
      durationMs: number;
    };
    expect(body).toMatchObject({
      cidr: "127.0.0.1/32",
      port: targetPort,
      hosts: ["127.0.0.1"],
      scanned: 1,
    });
    expect(body.durationMs).toBeGreaterThanOrEqual(0);
    expect(connectionCount).toBe(1);
  });

  it("returns an empty list when the configured host refuses the port", async () => {
    updateSettings(db, { scanNetworks: [{ cidr: "127.0.0.2/32", port: targetPort }] });

    const response = await scanRoute(scanRequest({ cidr: "127.0.0.2/32", port: targetPort }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      cidr: "127.0.0.2/32",
      port: targetPort,
      hosts: [],
      scanned: 1,
    });
  });

  it("requires authentication and a same-origin request", async () => {
    expect(
      (
        await scanRoute(
          scanRequest({ cidr: "127.0.0.1/32", port: targetPort }, { authenticated: false }),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await scanRoute(
          scanRequest(
            { cidr: "127.0.0.1/32", port: targetPort },
            { origin: "https://evil.example" },
          ),
        )
      ).status,
    ).toBe(403);
    expect(connectionCount).toBe(0);
  });

  it("refuses a pair that is not present in settings without scanning", async () => {
    updateSettings(db, { scanNetworks: [{ cidr: "127.0.0.2/32", port: targetPort }] });

    const response = await scanRoute(scanRequest({ cidr: "127.0.0.1/32", port: targetPort }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    await wait(25);
    expect(connectionCount).toBe(0);
  });

  it.each([
    ["a public range", { cidr: "8.8.8.0/24", port: 22 }],
    ["a network wider than /24", { cidr: "127.0.0.0/23", port: 22 }],
    ["a malformed CIDR", { cidr: "not-a-network", port: 22 }],
    ["port zero", { cidr: "127.0.0.1/32", port: 0 }],
    ["a port above 65535", { cidr: "127.0.0.1/32", port: 65_536 }],
  ])("rejects %s", async (_label, body) => {
    const response = await scanRoute(scanRequest(body));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  });

  it("enforces the three-second cooldown after a completed scan", async () => {
    const first = await scanRoute(scanRequest({ cidr: "127.0.0.1/32", port: targetPort }));
    expect(first.status).toBe(200);
    const afterFirst = connectionCount;

    const second = await scanRoute(scanRequest({ cidr: "127.0.0.1/32", port: targetPort }));

    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({ error: { code: "RATE_LIMITED" } });
    await wait(25);
    expect(connectionCount).toBe(afterFirst);
  });

  it("honors an aborted request signal before connecting", async () => {
    const controller = new AbortController();
    controller.abort();

    const response = await scanRoute(
      scanRequest({ cidr: "127.0.0.1/32", port: targetPort }, { signal: controller.signal }),
    );

    expect(response.status).toBe(504);
    expect(await response.json()).toMatchObject({ error: { code: "COMMAND_TIMEOUT" } });
    expect(connectionCount).toBe(0);
  });
});
