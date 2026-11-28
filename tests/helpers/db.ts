import { fileURLToPath } from "node:url";

import { createDb, type Database } from "@/lib/db/client";
import { migrateDatabase } from "@/lib/db/migrate";

export const testMigrationsFolder = fileURLToPath(new URL("../../drizzle/", import.meta.url));

/**
 * Creates a fresh in-memory SQLite database with foreign keys enabled and the
 * committed Drizzle migrations applied. One database per test keeps tests
 * isolated without touching the filesystem.
 */
export function createTestDb(): Database {
  const db = createDb(":memory:");
  migrateDatabase(db, testMigrationsFolder);
  return db;
}
