import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../../helpers/db";
import type { Database } from "@/lib/db";
import {
  createSshKey,
  deleteSshKey,
  getSshKey,
  isKeyFileInUse,
  listSshKeys,
} from "@/lib/db/repositories/ssh-keys";
import { createServer } from "@/lib/db/repositories/servers";

let db: Database;

beforeEach(() => {
  db = createTestDb();
});

describe("ssh_keys repository", () => {
  it("creates, reads and lists metadata rows", () => {
    const row = createSshKey(db, {
      name: "id_ed25519",
      keyType: "ed25519",
      passphraseEncrypted: "v1:a:b:c",
    });

    expect(row).toMatchObject({
      name: "id_ed25519",
      keyType: "ed25519",
      passphraseEncrypted: "v1:a:b:c",
    });
    expect(row.createdAt).toBeGreaterThan(0);
    expect(getSshKey(db, "id_ed25519")).toEqual(row);
    expect(getSshKey(db, "missing")).toBeUndefined();
    expect(listSshKeys(db).map((entry) => entry.name)).toEqual(["id_ed25519"]);
  });

  it("stores null key type and passphrase for plain keys", () => {
    const row = createSshKey(db, {
      name: "plain",
      keyType: null,
      passphraseEncrypted: null,
    });

    expect(row.keyType).toBeNull();
    expect(row.passphraseEncrypted).toBeNull();
  });

  it("deletes metadata idempotently", () => {
    createSshKey(db, { name: "one", keyType: null, passphraseEncrypted: null });

    expect(deleteSshKey(db, "one")).toBe(true);
    expect(deleteSshKey(db, "one")).toBe(false);
    expect(listSshKeys(db)).toEqual([]);
  });

  it("detects whether any server uses a key file", () => {
    expect(isKeyFileInUse(db, "id_ed25519")).toBe(false);

    createServer(db, {
      name: "web",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:" + "a".repeat(43),
    });

    expect(isKeyFileInUse(db, "id_ed25519")).toBe(true);
    expect(isKeyFileInUse(db, "other")).toBe(false);
  });
});
