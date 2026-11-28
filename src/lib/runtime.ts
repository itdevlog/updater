import { loadEnv, type AppEnv } from "@/lib/config/env";
import { getDb, type Database } from "@/lib/db";
import { migrateDatabase } from "@/lib/db/migrate";
import { getSettings } from "@/lib/db/repositories/settings";
import type { Settings } from "@/lib/domain/settings";
import { jobLogBus, type JobLogBus } from "@/lib/jobs/bus";
import { createJobDeps, type JobDeps } from "@/lib/jobs/execute";
import { recoverRunningJobs } from "@/lib/jobs/queue";
import { JobWorker } from "@/lib/jobs/worker";

export interface AppRuntime {
  env: AppEnv;
  db: Database;
  settings: Settings;
  bus: JobLogBus;
  worker: JobWorker;
}

export interface StartRuntimeOptions {
  env?: AppEnv;
  db?: Database;
  settings?: Settings;
  bus?: JobLogBus;
  deps?: Omit<Partial<JobDeps>, "db">;
  /** Set false in tests that only need migrations/recovery. */
  startWorker?: boolean;
}

interface RuntimeGlobal {
  __updaterRuntime?: AppRuntime;
  __updaterRuntimeStarting?: Promise<AppRuntime>;
}

const globals = globalThis as typeof globalThis & RuntimeGlobal;

async function boot(options: StartRuntimeOptions): Promise<AppRuntime> {
  const env = options.env ?? loadEnv();
  const db = options.db ?? getDb();

  migrateDatabase(db, env.migrationsDir);

  // Any `running` row belongs to a process that no longer exists: it must not
  // block the queue forever.
  recoverRunningJobs(db, Date.now());

  const settings = options.settings ?? getSettings(db);
  const bus = options.bus ?? jobLogBus;
  const deps = createJobDeps(db, settings, {
    ...options.deps,
    keysDir: env.keysDir,
  });

  const worker = new JobWorker({ db, deps, settings, bus });
  if (options.startWorker !== false) {
    worker.start();
  }

  return { env, db, settings, bus, worker };
}

/**
 * Boots the single in-process runtime: migrate, recover interrupted jobs, and
 * start the worker. Scheduler and retention are added in Task 17. The promise
 * and the resulting runtime are cached on `globalThis` so Next.js dev reloads
 * and duplicate instrumentation calls share one worker and one SQLite handle.
 */
export async function startRuntime(options: StartRuntimeOptions = {}): Promise<AppRuntime> {
  if (globals.__updaterRuntime !== undefined) {
    return globals.__updaterRuntime;
  }
  if (globals.__updaterRuntimeStarting !== undefined) {
    return globals.__updaterRuntimeStarting;
  }

  const starting = boot(options)
    .then((runtime) => {
      globals.__updaterRuntime = runtime;
      return runtime;
    })
    .finally(() => {
      globals.__updaterRuntimeStarting = undefined;
    });

  globals.__updaterRuntimeStarting = starting;
  return starting;
}

export function getRuntime(): AppRuntime | undefined {
  return globals.__updaterRuntime;
}

/** Stops the worker and clears the singleton; intended for tests/shutdown. */
export async function stopRuntime(): Promise<void> {
  const runtime = globals.__updaterRuntime;
  globals.__updaterRuntime = undefined;
  globals.__updaterRuntimeStarting = undefined;

  if (runtime !== undefined) {
    await runtime.worker.stop();
  }
}
