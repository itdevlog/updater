import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Sqlite from "better-sqlite3";
import { createDb } from "../src/lib/db/client";
import { migrateDatabase } from "../src/lib/db/migrate";
import { servers } from "../src/lib/db/schema";

const migrationsDir = path.resolve(process.cwd(), "drizzle");

async function main(): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "updater-backup-restore-"));
  fs.chmodSync(directory, 0o700);
  const sourcePath = path.join(directory, "source.db");
  const backupPath = path.join(directory, "backup.db");
  const restorePath = path.join(directory, "restored", "updater.db");

  const source = createDb(sourcePath);
  let backup: Sqlite.Database | undefined;
  let restored: Sqlite.Database | undefined;

  try {
    migrateDatabase(source, migrationsDir);

    const now = Date.now();
    source
      .insert(servers)
      .values({
        id: "backup-server",
        name: "Backup Drill Host",
        host: "backup.example.invalid",
        port: 22,
        username: "deploy",
        keyFile: "id_ed25519",
        hostKeyFingerprint: `SHA256:${"B".repeat(43)}`,
        tags: JSON.stringify(["backup", "drill"]),
        status: "online",
        createdAt: now,
        updatedAt: now,
      })
      .run();

    assert.equal(source.$client.pragma("journal_mode", { simple: true }), "wal");
    assert.equal(
      Number(
        (source.$client.prepare("select count(*) as count from servers").get() as { count: number })
          .count,
      ),
      1,
    );

    // Online backup while the source connection is open and WAL is active.
    await source.$client.backup(backupPath);
    assert.ok(fs.statSync(backupPath).size > 0, "backup file must not be empty");

    backup = new Sqlite(backupPath);
    assert.equal(integrity(backup), "ok");
    assert.equal(readServerName(backup, "backup-server"), "Backup Drill Host");

    // Restore drill: copy the logical backup into a brand-new database path.
    fs.mkdirSync(path.dirname(restorePath), { recursive: true, mode: 0o700 });
    await backup.backup(restorePath);
    backup.close();
    backup = undefined;

    restored = new Sqlite(restorePath);
    assert.equal(integrity(restored), "ok");
    assert.equal(readServerName(restored, "backup-server"), "Backup Drill Host");

    const tables = restored
      .prepare("select name from sqlite_master where type='table' order by name")
      .all()
      .map((row) => (row as { name: string }).name);
    assert.ok(tables.includes("servers"), "restored schema must include servers");
    assert.ok(tables.includes("jobs"), "restored schema must include jobs");

    console.log("backup-restore: source WAL database backed up with better-sqlite3 backup()");
    console.log(`backup-restore: integrity_check=ok at ${backupPath}`);
    console.log(`backup-restore: restored to a new path with integrity_check=ok at ${restorePath}`);
    console.log("backup-restore: server row read back successfully");
  } finally {
    backup?.close();
    restored?.close();
    source.$client.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function integrity(db: Sqlite.Database): string {
  const row = db.pragma("integrity_check", { simple: true });
  return String(row);
}

function readServerName(db: Sqlite.Database, id: string): string {
  const row = db.prepare("select name from servers where id = ?").get(id) as
    { name?: string } | undefined;
  assert.ok(row !== undefined, `server ${id} must exist after restore`);
  return String(row.name);
}

main().catch((error: unknown) => {
  console.error("backup-restore: FAILED");
  console.error(error);
  process.exitCode = 1;
});
