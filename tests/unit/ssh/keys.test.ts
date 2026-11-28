import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { UpdaterError } from "@/lib/errors";
import { listKeyFiles, resolveKeyPath } from "@/lib/ssh/keys";

const tempDirs: string[] = [];

function makeKeysDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "updater-keys-"));
  tempDirs.push(dir);
  return dir;
}

function writeKey(dir: string, name: string, mode = 0o600, content = "key"): string {
  const file = path.join(dir, name);
  writeFileSync(file, content, { mode });
  chmodSync(file, mode);
  return file;
}

function captureError(fn: () => unknown): UpdaterError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(UpdaterError);
    return error as UpdaterError;
  }
  throw new Error("expected the call to throw");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

describe("resolveKeyPath", () => {
  it("resolves an owner-read key inside the keys directory", () => {
    const dir = makeKeysDir();
    const file = writeKey(dir, "id_ed25519", 0o600);

    expect(resolveKeyPath(dir, "id_ed25519")).toBe(realpathSync(file));
  });

  it("accepts 0400 keys", () => {
    const dir = makeKeysDir();
    const file = writeKey(dir, "readonly", 0o400);

    expect(resolveKeyPath(dir, "readonly")).toBe(realpathSync(file));
  });

  it("rejects keys readable or writable by group or others", () => {
    const dir = makeKeysDir();

    for (const mode of [0o644, 0o640, 0o604, 0o660, 0o602]) {
      writeKey(dir, `key-${mode.toString(8)}`, mode);
    }

    for (const mode of [0o644, 0o640, 0o604, 0o660, 0o602]) {
      const error = captureError(() => resolveKeyPath(dir, `key-${mode.toString(8)}`));
      expect(error.code).toBe("KEY_PERMISSIONS");
      expect(error.message).toMatch(/KEY_PERMISSIONS/);
    }
  });

  it("rejects a key that is not readable by its owner", () => {
    const dir = makeKeysDir();
    writeKey(dir, "write-only", 0o200);

    const error = captureError(() => resolveKeyPath(dir, "write-only"));

    expect(error.code).toBe("KEY_PERMISSIONS");
  });

  it("rejects path traversal and absolute paths", () => {
    const dir = makeKeysDir();
    writeKey(dir, "id_ed25519");

    for (const keyFile of ["../outside", "../../etc/passwd", "/etc/passwd", "sub/key"]) {
      const error = captureError(() => resolveKeyPath(dir, keyFile));
      expect(error.code).toBe("KEY_NOT_FOUND");
      expect(error.message).toMatch(/KEY_NOT_FOUND/);
    }
  });

  it("rejects missing keys, directories and empty names", () => {
    const dir = makeKeysDir();
    mkdirSync(path.join(dir, "folder"));

    for (const keyFile of ["missing", "folder", "", ".", ".."]) {
      const error = captureError(() => resolveKeyPath(dir, keyFile));
      expect(error.code).toBe("KEY_NOT_FOUND");
    }
  });

  it("rejects a symlink that escapes the keys directory", () => {
    const dir = makeKeysDir();
    const outsideDir = makeKeysDir();
    const outside = writeKey(outsideDir, "outside", 0o600);
    symlinkSync(outside, path.join(dir, "escape"));

    const error = captureError(() => resolveKeyPath(dir, "escape"));

    expect(error.code).toBe("KEY_NOT_FOUND");
  });

  it("follows a symlink that stays inside the keys directory", () => {
    const dir = makeKeysDir();
    const target = writeKey(dir, "target", 0o600);
    symlinkSync(target, path.join(dir, "alias"));

    expect(resolveKeyPath(dir, "alias")).toBe(realpathSync(target));
  });

  it("rejects a missing keys directory", () => {
    const dir = path.join(makeKeysDir(), "does-not-exist");

    const error = captureError(() => resolveKeyPath(dir, "id_ed25519"));

    expect(error.code).toBe("KEY_NOT_FOUND");
  });
});

describe("listKeyFiles", () => {
  it("lists regular files with size and modification time", () => {
    const dir = makeKeysDir();
    writeKey(dir, "b_key", 0o600, "bbbb");
    const aKey = writeKey(dir, "a_key", 0o600, "aa");
    mkdirSync(path.join(dir, "nested"));
    writeFileSync(path.join(dir, "nested", "hidden"), "nested");

    const files = listKeyFiles(dir);

    expect(files.map((file) => file.name)).toEqual(["a_key", "b_key"]);
    expect(files[0]).toEqual({
      name: "a_key",
      size: 2,
      modifiedAt: expect.any(Number),
    });
    expect(files[0].modifiedAt).toBeGreaterThan(0);
    expect(files[1].size).toBe(4);
    expect(files[0].modifiedAt).toBeLessThanOrEqual(Date.now());
    expect(files.map((file) => file.name)).not.toContain("nested");
    expect(realpathSync(aKey)).toBe(path.join(realpathSync(dir), "a_key"));
  });

  it("returns an empty list when the keys directory does not exist", () => {
    expect(listKeyFiles(path.join(makeKeysDir(), "missing"))).toEqual([]);
  });
});
