import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UpdaterError } from "@/lib/errors";
import { listKeyFiles, resolveKeyPath } from "@/lib/ssh/keys";

let keysDir: string;
let outsideDir: string;

beforeEach(() => {
  keysDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-keys-"));
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-outside-"));
});

afterEach(() => {
  fs.rmSync(keysDir, { recursive: true, force: true });
  fs.rmSync(outsideDir, { recursive: true, force: true });
});

function writeKey(name: string, mode = 0o600): string {
  const filename = path.join(keysDir, name);
  fs.writeFileSync(filename, "-----BEGIN OPENSSH PRIVATE KEY-----\n", { mode });
  fs.chmodSync(filename, mode);
  return filename;
}

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(UpdaterError);
    expect((error as UpdaterError).code).toBe(code);
    return;
  }

  throw new Error(`Expected action to fail with ${code}`);
}

describe("resolveKeyPath", () => {
  it("resolves a safe key file inside KEYS_DIR to its real path", () => {
    const filename = writeKey("id_ed25519");

    expect(resolveKeyPath(keysDir, "id_ed25519")).toBe(fs.realpathSync(filename));
  });

  it("accepts owner-only read permissions", () => {
    const filename = writeKey("readonly", 0o400);

    expect(resolveKeyPath(keysDir, "readonly")).toBe(fs.realpathSync(filename));
  });

  it("rejects missing files and path traversal with KEY_NOT_FOUND", () => {
    expectCode(() => resolveKeyPath(keysDir, "missing"), "KEY_NOT_FOUND");
    expectCode(() => resolveKeyPath(keysDir, "../outside"), "KEY_NOT_FOUND");
    expectCode(() => resolveKeyPath(keysDir, path.join(outsideDir, "key")), "KEY_NOT_FOUND");
    expectCode(() => resolveKeyPath(keysDir, ""), "KEY_NOT_FOUND");
    expectCode(() => resolveKeyPath(keysDir, "key\0evil"), "KEY_NOT_FOUND");
  });

  it("rejects symlinks that escape KEYS_DIR and non-regular files", () => {
    const outside = path.join(outsideDir, "outside-key");
    fs.writeFileSync(outside, "outside", { mode: 0o600 });
    fs.chmodSync(outside, 0o600);
    fs.symlinkSync(outside, path.join(keysDir, "escape"));
    fs.mkdirSync(path.join(keysDir, "nested"));

    expectCode(() => resolveKeyPath(keysDir, "escape"), "KEY_NOT_FOUND");
    expectCode(() => resolveKeyPath(keysDir, "nested"), "KEY_NOT_FOUND");
  });

  it("rejects group/other permissions and unreadable owner mode with KEY_PERMISSIONS", () => {
    writeKey("group-readable", 0o640);
    writeKey("world-readable", 0o604);
    writeKey("group-writable", 0o660);
    writeKey("no-owner-read", 0o200);

    for (const name of ["group-readable", "world-readable", "group-writable", "no-owner-read"]) {
      expectCode(() => resolveKeyPath(keysDir, name), "KEY_PERMISSIONS");
    }
  });
});

describe("listKeyFiles", () => {
  it("lists only regular files inside KEYS_DIR in deterministic order", () => {
    writeKey("b_key", 0o600);
    writeKey("a_key", 0o400);
    writeKey("unsafe", 0o644);
    fs.mkdirSync(path.join(keysDir, "directory"));

    const outside = path.join(outsideDir, "outside-key");
    fs.writeFileSync(outside, "outside", { mode: 0o600 });
    fs.symlinkSync(outside, path.join(keysDir, "escape"));
    fs.symlinkSync(path.join(keysDir, "a_key"), path.join(keysDir, "alias"));

    expect(listKeyFiles(keysDir).map((key) => key.name)).toEqual([
      "a_key",
      "alias",
      "b_key",
      "unsafe",
    ]);
  });

  it("throws KEY_NOT_FOUND when KEYS_DIR does not exist", () => {
    expectCode(() => listKeyFiles(path.join(keysDir, "missing")), "KEY_NOT_FOUND");
  });
});
