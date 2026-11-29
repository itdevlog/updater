import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import BetterSqlite3 from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

import { loadEnv } from "@/lib/config/env";

import * as schema from "./schema";

export type Database = BetterSQLite3Database<typeof schema>;

/**
 * Opens (or creates) a SQLite database at `filename` and returns a Drizzle
 * client. WAL journaling keeps readers from blocking the writer; foreign key
 * enforcement is off by default in SQLite and must be enabled per connection.
 */
export function createDb(filename: string): Database {
  const sqlite = new BetterSqlite3(filename);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");

  return drizzle(sqlite, { schema });
}

const globalForDb = globalThis as typeof globalThis & {
  __updaterDatabase?: Database;
};

/**
 * Returns the process-wide application database. Configuration is loaded
 * lazily so importing modules (for example during a Next.js build) does not
 * require runtime secrets.
 */
export function getDb(): Database {
  if (globalForDb.__updaterDatabase === undefined) {
    const env = loadEnv();
    mkdirSync(dirname(env.databasePath), { recursive: true });
    globalForDb.__updaterDatabase = createDb(env.databasePath);
  }

  return globalForDb.__updaterDatabase;
}
