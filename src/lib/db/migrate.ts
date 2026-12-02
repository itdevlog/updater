import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import type { Database } from "./client";

/**
 * Applies every pending migration from `folder` in order. This is synchronous
 * and must complete before workers, schedulers, or route handlers start.
 *
 * Drizzle wraps the whole migration run in a SQLite transaction. SQLite ignores
 * `PRAGMA foreign_keys` inside a transaction, so table-rebuild migrations would
 * otherwise drop parent rows and cascade-delete children before the new table
 * is in place. Disable enforcement on the connection for the migration run and
 * restore it immediately afterwards; the transaction still makes the schema
 * and data changes atomic.
 */
export function migrateDatabase(db: Database, folder: string): void {
  const foreignKeysEnabled = db.pragma("foreign_keys", { simple: true }) === 1;

  if (foreignKeysEnabled) {
    db.pragma("foreign_keys = OFF");
  }

  try {
    migrate(db, { migrationsFolder: folder });
  } finally {
    if (foreignKeysEnabled) {
      db.pragma("foreign_keys = ON");
    }
  }
}
