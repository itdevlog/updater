import { asc, eq } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { servers, sshKeys, type NewSshKeyRow, type SshKeyRow } from "@/lib/db/schema";
import { UpdaterError } from "@/lib/errors";

export interface NewSshKeyInput {
  name: string;
  keyType?: string | null;
  passphraseEncrypted?: string | null;
}

/** Adds one metadata row. File ownership remains in the SSH key store. */
export function createSshKey(db: Database, input: NewSshKeyInput): SshKeyRow {
  const now = Date.now();

  db.insert(sshKeys)
    .values({
      name: input.name,
      keyType: input.keyType ?? null,
      passphraseEncrypted: input.passphraseEncrypted ?? null,
      createdAt: now,
      updatedAt: now,
    } satisfies NewSshKeyRow)
    .run();

  const row = getSshKey(db, input.name);
  if (row === undefined) {
    throw new UpdaterError("INTERNAL", "SSH key metadata was not created");
  }

  return row;
}

export function getSshKey(db: Database, name: string): SshKeyRow | undefined {
  return db.select().from(sshKeys).where(eq(sshKeys.name, name)).get();
}

export function listSshKeys(db: Database): SshKeyRow[] {
  return db.select().from(sshKeys).orderBy(asc(sshKeys.name)).all();
}

export function deleteSshKey(db: Database, name: string): boolean {
  return db.delete(sshKeys).where(eq(sshKeys.name, name)).run().changes > 0;
}

/**
 * A key is in use when any stored server references its file name. There is no
 * foreign key: `servers.keyFile` remains the authoritative filename.
 */
export function isKeyFileInUse(db: Database, name: string): boolean {
  return (
    db.select({ id: servers.id }).from(servers).where(eq(servers.keyFile, name)).get() !== undefined
  );
}
