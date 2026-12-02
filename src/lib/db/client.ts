import fs from "node:fs";
import path from "node:path";
import Sqlite from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { loadEnv } from "@/lib/config/env";
import { migrateDatabase } from "./migrate";
import * as schema from "./schema";

export const BUSY_TIMEOUT_MS = 5000;

export const CASEFOLD_SQL_FUNCTION = "casefold";

/**
 * Unicode-aware case folding for SQLite. SQLite's built-in `lower()` only
 * lowercases ASCII, which breaks RU/Cyrillic search. The same helper is
 * registered on every connection and applied to both columns and parameters.
 */
export function casefold(value: unknown): string {
  return typeof value === "string" ? value.toLowerCase() : "";
}

export function registerDbFunctions(client: Sqlite.Database): void {
  client.function(CASEFOLD_SQL_FUNCTION, { deterministic: true }, casefold);
}

export type Database = BetterSQLite3Database<typeof schema> & {
  $client: Sqlite.Database;
  pragma: Sqlite.Database["pragma"];
};

/**
 * Opens a SQLite database, applies the connection pragmas required by the
 * design (WAL, enforced foreign keys, a bounded busy timeout), and wraps it in
 * Drizzle. `:memory:` databases keep their `memory` journal mode.
 */
export function createDb(filename: string): Database {
  if (filename !== ":memory:") {
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  }

  const client = new Sqlite(filename);
  client.pragma("journal_mode = WAL");
  client.pragma("foreign_keys = ON");
  client.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
  registerDbFunctions(client);

  const db = drizzle(client, { schema });

  return Object.assign(db, { pragma: client.pragma.bind(client) }) as Database;
}

let shared: Database | undefined;

/**
 * Returns the process-wide database connection and runs pending migrations
 * before any consumer (worker, scheduler, route handler) can use it.
 */
export function getDb(): Database {
  if (shared === undefined) {
    const env = loadEnv();
    const db = createDb(env.databasePath);
    migrateDatabase(db, env.migrationsDir);
    shared = db;
  }

  return shared;
}
