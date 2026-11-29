import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import type { Database } from "./client";

/**
 * Applies the committed Drizzle migrations from `folder` (the `drizzle/`
 * directory) to `db`. Safe to call on every startup: Drizzle tracks applied
 * migrations in its own bookkeeping table.
 */
export function migrateDatabase(db: Database, folder: string): void {
  migrate(db, { migrationsFolder: folder });
}
