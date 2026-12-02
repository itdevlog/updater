import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as listKeys } from "@/app/api/keys/route";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { listKeyFiles } from "@/lib/ssh/keys";

const SECRET = "s".repeat(32);
let keysDir: string;
let token: string;

beforeAll(async () => {
  keysDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-keys-api-"));
  fs.writeFileSync(path.join(keysDir, "id_ed25519"), "private key", { mode: 0o600 });
  fs.chmodSync(path.join(keysDir, "id_ed25519"), 0o600);

  process.env.ADMIN_PASSWORD = "admin-password-123";
  process.env.SESSION_SECRET = SECRET;
  process.env.KEYS_DIR = keysDir;
  token = await createSessionToken(SECRET);
});

afterAll(() => {
  fs.rmSync(keysDir, { recursive: true, force: true });
});

function keyRequest(authenticated = true): NextRequest {
  const headers = new Headers();
  if (authenticated) {
    headers.set("cookie", `${SESSION_COOKIE}=${token}`);
  }

  return new NextRequest("http://updater.local/api/keys", { headers });
}

describe("GET /api/keys", () => {
  it("lists only key names from KEYS_DIR", async () => {
    expect(listKeyFiles(keysDir).map((key) => key.name)).toEqual(["id_ed25519"]);

    const response = await listKeys(keyRequest());
    const raw = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(raw)).toEqual({ keys: [{ name: "id_ed25519" }] });
    expect(raw).not.toContain(keysDir);
    expect(raw).not.toContain("private key");
  });

  it("requires an authenticated session", async () => {
    const response = await listKeys(keyRequest(false));

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  });
});
