import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, migrateDatabase, type Database } from "@/lib/db";
import { createTestDb } from "../../helpers/db";

const FULL_MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");

const createdDirs: string[] = [];
const openDbs: Database[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.$client.close();
  }
  for (const directory of createdDirs.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function legacyDatabase(): Database {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "updater-legacy-migration-"));
  createdDirs.push(directory);
  const migrations = path.join(directory, "migrations");
  const meta = path.join(migrations, "meta");
  fs.mkdirSync(meta, { recursive: true });

  for (const filename of [
    "0000_optimal_angel.sql",
    "0001_true_tyrannus.sql",
    "0002_rapid_vargas.sql",
  ]) {
    fs.copyFileSync(path.join(FULL_MIGRATIONS_DIR, filename), path.join(migrations, filename));
  }

  const journal = JSON.parse(
    fs.readFileSync(path.join(FULL_MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"),
  ) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, 3);
  fs.writeFileSync(path.join(meta, "_journal.json"), JSON.stringify(journal));

  const db = createDb(path.join(directory, "updater.db"));
  openDbs.push(db);
  migrateDatabase(db, migrations);
  return db;
}

function serverColumns(db: Database) {
  return db.pragma("table_info(servers)") as Array<{
    name: string;
    type: string;
    notnull: number;
    dflt_value: string | null;
  }>;
}

describe("migration 0003 password authentication", () => {
  it("preserves existing key servers, columns, indexes and foreign keys", () => {
    const db = legacyDatabase();
    const now = 1_800_000_000_000;

    db.$client
      .prepare(
        `insert into servers
          (id, name, host, port, username, keyFile, hostKeyFingerprint, tags, status,
           createdAt, updatedAt)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "legacy-server",
        "Legacy",
        "192.0.2.10",
        2222,
        "root",
        "id_ed25519",
        `SHA256:${"a".repeat(43)}`,
        '["prod"]',
        "online",
        now,
        now,
      );
    db.$client
      .prepare(
        `insert into services
          (id, serverId, type, name, identifier, createdAt, updatedAt)
         values (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("legacy-service", "legacy-server", "git", "app", "/srv/app", now, now);
    db.$client
      .prepare(
        `insert into jobs (id, kind, serverId, serviceId, status, createdAt)
         values (?, ?, ?, ?, ?, ?)`,
      )
      .run("legacy-job", "check", "legacy-server", "legacy-service", "queued", now);
    db.$client
      .prepare(
        `insert into package_updates
          (serverId, package, currentVersion, newVersion, checkedAt)
         values (?, ?, ?, ?, ?)`,
      )
      .run("legacy-server", "openssl", "1.0", "1.1", now);

    migrateDatabase(db, FULL_MIGRATIONS_DIR);

    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);

    const columns = serverColumns(db);
    const byName = new Map(columns.map((column) => [column.name, column]));

    expect(columns.map((column) => column.name)).toEqual(
      expect.arrayContaining(["keyFile", "authMethod", "passwordEncrypted"]),
    );
    expect(byName.get("keyFile")).toMatchObject({ notnull: 0 });
    expect(byName.get("authMethod")).toMatchObject({ notnull: 1 });
    expect(byName.get("authMethod")?.dflt_value?.replaceAll("'", "")).toBe("key");
    expect(byName.get("passwordEncrypted")).toMatchObject({ notnull: 0 });

    const row = db.$client
      .prepare(
        "select id, name, host, port, username, keyFile, authMethod, passwordEncrypted from servers where id = ?",
      )
      .get("legacy-server") as Record<string, unknown>;
    expect(row).toEqual({
      id: "legacy-server",
      name: "Legacy",
      host: "192.0.2.10",
      port: 2222,
      username: "root",
      keyFile: "id_ed25519",
      authMethod: "key",
      passwordEncrypted: null,
    });

    expect(db.$client.prepare("select count(*) as count from services").get()).toEqual({
      count: 1,
    });
    expect(db.$client.prepare("select count(*) as count from jobs").get()).toEqual({ count: 1 });
    expect(db.$client.prepare("select count(*) as count from package_updates").get()).toEqual({
      count: 1,
    });
    expect(
      db.$client.prepare("select serverId from services where id = ?").get("legacy-service"),
    ).toEqual({ serverId: "legacy-server" });
    expect(
      db.$client.prepare("select serverId, serviceId from jobs where id = ?").get("legacy-job"),
    ).toEqual({ serverId: "legacy-server", serviceId: "legacy-service" });

    const indexes = db.pragma("index_list(servers)") as Array<{ name: string; unique: number }>;
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "servers_host_port_username_unique", unique: 1 }),
        expect.objectContaining({ name: "servers_status_idx" }),
      ]),
    );

    const serviceFks = db.pragma("foreign_key_list(services)") as Array<{
      table: string;
      from: string;
      to: string;
      on_delete: string;
      on_update: string;
    }>;
    expect(serviceFks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: "servers",
          from: "serverId",
          to: "id",
          on_delete: "CASCADE",
          on_update: "NO ACTION",
        }),
      ]),
    );

    const jobFks = db.pragma("foreign_key_list(jobs)") as Array<{
      table: string;
      on_delete: string;
    }>;
    expect(jobFks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: "servers", on_delete: "CASCADE" }),
        expect.objectContaining({ table: "services", on_delete: "SET NULL" }),
      ]),
    );

    expect(() =>
      db.$client
        .prepare(
          `insert into servers
            (id, name, host, port, username, keyFile, tags, createdAt, updatedAt)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("duplicate", "Duplicate", "192.0.2.10", 2222, "root", "other", "[]", now, now),
    ).toThrow(/UNIQUE/i);

    expect(() =>
      db.$client
        .prepare(
          `insert into services
            (id, serverId, type, name, identifier, createdAt, updatedAt)
           values (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("orphan", "missing-server", "git", "orphan", "/srv/orphan", now, now),
    ).toThrow(/FOREIGN KEY/i);

    db.$client.prepare("delete from servers where id = ?").run("legacy-server");
    expect(db.$client.prepare("select count(*) as count from services").get()).toEqual({
      count: 0,
    });
    expect(db.$client.prepare("select count(*) as count from package_updates").get()).toEqual({
      count: 0,
    });
  });

  it("creates the new auth columns on a fresh database", () => {
    const db = createTestDb();
    openDbs.push(db);

    const byName = new Map(serverColumns(db).map((column) => [column.name, column]));

    expect(byName.get("keyFile")).toMatchObject({ notnull: 0 });
    expect(byName.get("authMethod")).toMatchObject({ notnull: 1 });
    expect(byName.get("passwordEncrypted")).toMatchObject({ notnull: 0 });
  });
});
