import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { GET } from "@/app/api/keys/route";
import { loadEnv } from "@/lib/config/env";

const originalEnv = {
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  SESSION_SECRET: process.env.SESSION_SECRET,
  KEYS_DIR: process.env.KEYS_DIR,
};

const tempDirs: string[] = [];

function makeKeysDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "updater-keys-api-"));
  tempDirs.push(dir);
  return dir;
}

function writeKey(dir: string, name: string, content: string): void {
  const file = path.join(dir, name);
  writeFileSync(file, content, { mode: 0o600 });
  chmodSync(file, 0o600);
}

function restoreEnv(key: keyof typeof originalEnv): void {
  const value = originalEnv[key];
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

beforeEach(() => {
  process.env.ADMIN_PASSWORD = "123456789012";
  process.env.SESSION_SECRET = "s".repeat(32);
});

afterAll(() => {
  restoreEnv("ADMIN_PASSWORD");
  restoreEnv("SESSION_SECRET");
  restoreEnv("KEYS_DIR");
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

describe("GET /api/keys", () => {
  it("lists key metadata without exposing key contents", async () => {
    const keysDir = makeKeysDir();
    process.env.KEYS_DIR = keysDir;
    writeKey(keysDir, "id_ed25519", "-----BEGIN OPENSSH PRIVATE KEY-----\nsecret\n");

    const response = await GET();
    const body = (await response.json()) as {
      keys: Array<{ name: string; size: number; modifiedAt: number }>;
    };

    expect(response.status).toBe(200);
    expect(body.keys.map((key) => key.name)).toEqual(["id_ed25519"]);
    expect(body.keys[0]).toEqual({
      name: "id_ed25519",
      size: expect.any(Number),
      modifiedAt: expect.any(Number),
    });
    expect(JSON.stringify(body)).not.toContain("BEGIN OPENSSH");
    expect(JSON.stringify(body)).not.toContain("secret");
  });

  it("returns an empty list when KEYS_DIR does not exist", async () => {
    const missing = path.join(makeKeysDir(), "missing");
    process.env.KEYS_DIR = missing;

    const response = await GET();
    const body = (await response.json()) as { keys: unknown[] };

    expect(response.status).toBe(200);
    expect(body.keys).toEqual([]);
    expect(loadEnv().keysDir).toBe(missing);
  });

  it("sorts keys by name", async () => {
    const keysDir = makeKeysDir();
    process.env.KEYS_DIR = keysDir;
    writeKey(keysDir, "b_key", "b");
    writeKey(keysDir, "a_key", "a");

    const response = await GET();
    const body = (await response.json()) as { keys: Array<{ name: string }> };

    expect(body.keys.map((key) => key.name)).toEqual(["a_key", "b_key"]);
  });
});
