import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { utils } from "ssh2";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db";
import { getSshKey } from "@/lib/db/repositories/ssh-keys";
import { createServer } from "@/lib/db/repositories/servers";
import { sshKeys } from "@/lib/db/schema";
import { UpdaterError } from "@/lib/errors";
import { withKeyLock } from "@/lib/ssh/key-lock";
import { deleteKey, listKeys, uploadKey } from "@/lib/ssh/key-store";
import { createTestDb } from "../../helpers/db";

const SECRET = "s".repeat(32);
const PASSPHRASE = "correct horse battery staple";
const MAX_PRIVATE_KEY_BYTES = 64 * 1024;

let db: Database;
let keysDir: string;
let plainKey: string;
let encryptedKey: string;
let publicKey: string;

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

async function expectCodeAsync(action: () => Promise<unknown>, code: string): Promise<void> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(UpdaterError);
    expect((error as UpdaterError).code).toBe(code);
    return;
  }

  throw new Error(`Expected action to fail with ${code}`);
}

function padKey(key: string, bytes: number): string {
  return key + " ".repeat(bytes - Buffer.byteLength(key));
}

beforeEach(() => {
  db = createTestDb();
  keysDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-key-store-"));
  const pair = utils.generateKeyPairSync("ed25519");
  plainKey = pair.private;
  publicKey = pair.public;
  encryptedKey = utils.generateKeyPairSync("ed25519", {
    passphrase: PASSPHRASE,
    cipher: "aes256-ctr",
    rounds: 16,
  }).private;
});

afterEach(() => {
  fs.rmSync(keysDir, { recursive: true, force: true });
});

describe("uploadKey", () => {
  it("creates an exclusive 0600 file and safe metadata for a plain key", () => {
    const metadata = uploadKey(db, keysDir, SECRET, {
      name: "id_ed25519",
      privateKey: plainKey,
    });

    const filename = path.join(keysDir, "id_ed25519");
    expect(fs.statSync(filename).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(filename, "utf8")).toBe(plainKey);
    expect(metadata).toMatchObject({
      name: "id_ed25519",
      keyType: "ed25519",
      hasPassphrase: false,
    });
    expect(metadata.size).toBe(Buffer.byteLength(plainKey));
    expect(metadata.modifiedAt).toBeGreaterThan(0);
    expect(getSshKey(db, "id_ed25519")).toMatchObject({
      keyType: "ed25519",
      passphraseEncrypted: null,
    });
  });

  it("forces 0600 even when the process umask would remove owner permissions", () => {
    const previousUmask = process.umask(0o777);
    try {
      uploadKey(db, keysDir, SECRET, { name: "umask-proof", privateKey: plainKey });
      expect(fs.statSync(path.join(keysDir, "umask-proof")).mode & 0o777).toBe(0o600);
    } finally {
      process.umask(previousUmask);
    }
  });

  it("encrypts a passphrase for an encrypted key and never stores plaintext", () => {
    const metadata = uploadKey(db, keysDir, SECRET, {
      name: "encrypted",
      privateKey: encryptedKey,
      passphrase: PASSPHRASE,
    });

    const row = getSshKey(db, "encrypted");
    expect(metadata.hasPassphrase).toBe(true);
    expect(metadata.keyType).toBe("ed25519");
    expect(row?.passphraseEncrypted).toMatch(/^v1:/);
    expect(row?.passphraseEncrypted).not.toContain(PASSPHRASE);
  });

  it("rejects an existing file without overwriting it", () => {
    const filename = path.join(keysDir, "id_ed25519");
    fs.writeFileSync(filename, "original", { mode: 0o600 });

    expectCode(
      () => uploadKey(db, keysDir, SECRET, { name: "id_ed25519", privateKey: plainKey }),
      "KEY_EXISTS",
    );
    expect(fs.readFileSync(filename, "utf8")).toBe("original");
  });

  it("rejects a symlink and never follows it", () => {
    const outside = path.join(keysDir, "..", `outside-${process.pid}`);
    fs.writeFileSync(outside, "outside", { mode: 0o600 });
    fs.symlinkSync(outside, path.join(keysDir, "linked"));
    const before = fs.readFileSync(outside, "utf8");

    try {
      expectCode(
        () => uploadKey(db, keysDir, SECRET, { name: "linked", privateKey: plainKey }),
        "KEY_EXISTS",
      );
      expect(fs.readFileSync(outside, "utf8")).toBe(before);
      expect(fs.lstatSync(path.join(keysDir, "linked")).isSymbolicLink()).toBe(true);
    } finally {
      fs.rmSync(outside, { force: true });
    }
  });

  it("rejects public keys, garbage, encrypted-without-passphrase and plain-with-passphrase", () => {
    for (const input of [
      { name: "public", privateKey: publicKey },
      { name: "garbage", privateKey: "not a key" },
      { name: "encrypted", privateKey: encryptedKey },
      { name: "plain", privateKey: plainKey, passphrase: "unexpected" },
    ]) {
      expectCode(() => uploadKey(db, keysDir, SECRET, input), "KEY_INVALID");
      expect(fs.existsSync(path.join(keysDir, input.name))).toBe(false);
    }
  });

  it("rejects a wrong passphrase for an encrypted key", () => {
    expectCode(
      () =>
        uploadKey(db, keysDir, SECRET, {
          name: "encrypted",
          privateKey: encryptedKey,
          passphrase: "wrong",
        }),
      "KEY_INVALID",
    );
  });

  it("rejects private keys and names at the exact limits", () => {
    const exact = padKey(plainKey, MAX_PRIVATE_KEY_BYTES);
    const exactMetadata = uploadKey(db, keysDir, SECRET, {
      name: "exact-limit",
      privateKey: exact,
    });

    expect(exactMetadata.size).toBe(MAX_PRIVATE_KEY_BYTES);
    expect(fs.statSync(path.join(keysDir, "exact-limit")).size).toBe(MAX_PRIVATE_KEY_BYTES);

    try {
      uploadKey(db, keysDir, SECRET, {
        name: "over-limit",
        privateKey: `${exact} `,
      });
      throw new Error("Expected the oversized key to be rejected");
    } catch (error) {
      expect(error).toBeInstanceOf(UpdaterError);
      expect((error as UpdaterError).code).toBe("KEY_INVALID");
      expect((error as UpdaterError).message).toContain("64 KiB");
    }

    expectCode(
      () => uploadKey(db, keysDir, SECRET, { name: "../escape", privateKey: plainKey }),
      "KEY_INVALID",
    );
    expectCode(
      () => uploadKey(db, keysDir, SECRET, { name: "..", privateKey: plainKey }),
      "KEY_INVALID",
    );
  });

  it("replaces hidden orphan metadata when the file is absent", () => {
    createSshKeyRow("orphan", db);

    const metadata = uploadKey(db, keysDir, SECRET, { name: "orphan", privateKey: plainKey });

    expect(metadata).toMatchObject({ name: "orphan", keyType: "ed25519" });
    expect(getSshKey(db, "orphan")).toMatchObject({
      keyType: "ed25519",
      passphraseEncrypted: null,
    });
    expect(fs.existsSync(path.join(keysDir, "orphan"))).toBe(true);
  });

  it("rolls back the file when the metadata insert fails", () => {
    db.$client
      .prepare(
        "CREATE TRIGGER fail_ssh_key_insert BEFORE INSERT ON ssh_keys BEGIN SELECT RAISE(ABORT, 'boom'); END",
      )
      .run();

    expect(() => uploadKey(db, keysDir, SECRET, { name: "stale", privateKey: plainKey })).toThrow();
    expect(fs.existsSync(path.join(keysDir, "stale"))).toBe(false);
  });
});

describe("listKeys", () => {
  it("merges files with metadata, hides orphan rows and inspects orphan files", () => {
    uploadKey(db, keysDir, SECRET, { name: "known", privateKey: plainKey });
    fs.writeFileSync(path.join(keysDir, "manual"), plainKey, { mode: 0o600 });
    fs.chmodSync(path.join(keysDir, "manual"), 0o600);
    createSshKeyRow("orphan-row", db);

    const entries = listKeys(db, keysDir);

    expect(entries.map((entry) => entry.name)).toEqual(["known", "manual"]);
    expect(entries[0]).toMatchObject({ keyType: "ed25519", hasPassphrase: false });
    expect(entries[1]).toMatchObject({ keyType: "ed25519", hasPassphrase: false });
    expect(entries.some((entry) => entry.name === "orphan-row")).toBe(false);
  });

  it("reports null type for a manual encrypted file that has no metadata", () => {
    fs.writeFileSync(path.join(keysDir, "manual-encrypted"), encryptedKey, { mode: 0o600 });
    fs.chmodSync(path.join(keysDir, "manual-encrypted"), 0o600);

    expect(listKeys(db, keysDir)).toEqual([
      expect.objectContaining({
        name: "manual-encrypted",
        keyType: null,
        hasPassphrase: false,
      }),
    ]);
  });

  it("does not list files that keyFileSchema cannot address for deletion", () => {
    fs.writeFileSync(path.join(keysDir, "unaddressable name"), plainKey, { mode: 0o600 });
    fs.chmodSync(path.join(keysDir, "unaddressable name"), 0o600);

    expect(listKeys(db, keysDir)).toEqual([]);
  });
});

describe("deleteKey", () => {
  it("refuses to delete a key used by a server and keeps both file and row", async () => {
    uploadKey(db, keysDir, SECRET, { name: "in-use", privateKey: plainKey });
    createServer(db, {
      name: "web",
      host: "192.0.2.10",
      username: "root",
      keyFile: "in-use",
      hostKeyFingerprint: "SHA256:" + "a".repeat(43),
    });

    await expectCodeAsync(() => deleteKey(db, keysDir, "in-use"), "KEY_IN_USE");
    expect(fs.existsSync(path.join(keysDir, "in-use"))).toBe(true);
    expect(getSshKey(db, "in-use")).toBeDefined();
  });

  it("deletes metadata and the file, and treats a missing file as success", async () => {
    uploadKey(db, keysDir, SECRET, { name: "unused", privateKey: plainKey });
    await deleteKey(db, keysDir, "unused");

    expect(fs.existsSync(path.join(keysDir, "unused"))).toBe(false);
    expect(getSshKey(db, "unused")).toBeUndefined();

    createSshKeyRow("missing-file", db);
    await deleteKey(db, keysDir, "missing-file");
    expect(getSshKey(db, "missing-file")).toBeUndefined();
  });

  it("keeps the metadata row when the keys directory cannot be resolved", async () => {
    uploadKey(db, keysDir, SECRET, { name: "unavailable", privateKey: plainKey });
    fs.rmSync(keysDir, { recursive: true, force: true });

    await expectCodeAsync(() => deleteKey(db, keysDir, "unavailable"), "INTERNAL");
    expect(getSshKey(db, "unavailable")).toBeDefined();
  });

  it("serializes deletion behind an active server-create reservation and rechecks use", async () => {
    uploadKey(db, keysDir, SECRET, { name: "reserved", privateKey: plainKey });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reservation = withKeyLock("reserved", async () => {
      await gate;
      createServer(db, {
        name: "reserved-server",
        host: "192.0.2.11",
        username: "root",
        keyFile: "reserved",
        hostKeyFingerprint: "SHA256:" + "b".repeat(43),
      });
    });

    let deletionSettled = false;
    const deletion = deleteKey(db, keysDir, "reserved").finally(() => {
      deletionSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deletionSettled).toBe(false);

    release();
    await reservation;
    await expectCodeAsync(() => deletion, "KEY_IN_USE");
    expect(fs.existsSync(path.join(keysDir, "reserved"))).toBe(true);
    expect(getSshKey(db, "reserved")).toBeDefined();
  });
});

function createSshKeyRow(name: string, database: Database): void {
  const now = Date.now();
  database
    .insert(sshKeys)
    .values({ name, keyType: null, passphraseEncrypted: null, createdAt: now, updatedAt: now })
    .run();
}
