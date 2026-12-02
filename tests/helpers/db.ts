import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDb, migrateDatabase, type Database } from "@/lib/db";

export const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");

export interface TestFileDb {
  db: Database;
  filename: string;
  cleanup: () => void;
}

/**
 * Creates an isolated in-memory database with every migration applied.
 * `:memory:` never uses WAL, so WAL is proven separately on a file database.
 */
export function createTestDb(): Database {
  const db = createDb(":memory:");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrateDatabase(db, MIGRATIONS_DIR);
  return db;
}

/**
 * Creates a temporary on-disk database with every migration applied. Used to
 * verify file-only behavior such as WAL mode.
 */
export function createTestFileDb(): TestFileDb {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "updater-db-"));
  const filename = path.join(directory, "updater.db");
  const db = createDb(filename);
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrateDatabase(db, MIGRATIONS_DIR);

  return {
    db,
    filename,
    cleanup: () => {
      db.$client.close();
      fs.rmSync(directory, { recursive: true, force: true });
    },
  };
}
