import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import type { Database } from "./client";

/**
 * Applies every pending migration from `folder` in order. This is synchronous
 * and must complete before workers, schedulers, or route handlers start.
 */
export function migrateDatabase(db: Database, folder: string): void {
  migrate(db, { migrationsFolder: folder });
}
