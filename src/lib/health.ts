import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { UpdaterError } from "@/lib/errors";

export interface HealthStatus {
  status: "ok";
}

/**
 * Executes a trivial query so the health endpoint fails when SQLite is
 * unreachable or the schema connection is broken.
 */
export function checkHealth(db: Database): HealthStatus {
  db.run(sql`select 1`);
  return { status: "ok" };
}

/**
 * Health reflects the runtime-initialized connection. A process that has not
 * completed env/database/migration/recovery setup is not ready to serve jobs,
 * so it stays unhealthy instead of lazily opening a second database handle.
 */
export function checkRuntimeHealth(runtime: { db: Database } | undefined): HealthStatus {
  if (runtime === undefined) {
    throw new UpdaterError("INTERNAL", "Application runtime is not initialized");
  }

  return checkHealth(runtime.db);
}
