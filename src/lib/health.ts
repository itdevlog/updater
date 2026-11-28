import { sql } from "drizzle-orm";

import type { Database } from "@/lib/db/client";

/**
 * Executes a trivial query to prove the SQLite connection and schema are
 * usable. Throws when the database cannot be read.
 */
export function checkHealth(db: Database): { status: "ok" } {
  db.run(sql`select 1`);
  return { status: "ok" };
}
