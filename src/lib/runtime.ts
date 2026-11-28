import { loadEnv, type AppEnv } from "@/lib/config/env";
import { getDb, type Database } from "@/lib/db";
import { migrateDatabase } from "@/lib/db/migrate";
import { getSettings } from "@/lib/db/repositories/settings";
import type { Settings } from "@/lib/domain/settings";
import { jobLogBus, type JobLogBus } from "@/lib/jobs/bus";
import { createJobDeps, type JobDeps } from "@/lib/jobs/execute";
import { recoverRunningJobs } from "@/lib/jobs/queue";
import { RetentionRunner } from "@/lib/jobs/retention";
import { JobScheduler } from "@/lib/jobs/scheduler";
import { JobWorker } from "@/lib/jobs/worker";

export interface AppRuntime {
  env: AppEnv;
  db: Database;
  settings: Settings;
  bus: JobLogBus;
  worker: JobWorker;
  scheduler: JobScheduler;
  retention: RetentionRunner;
}

export interface StartRuntimeOptions {
  env?: AppEnv;
  db?: Database;
  settings?: Settings;
  bus?: JobLogBus;
  deps?: Omit<Partial<JobDeps>, "db">;
  /** Set false in tests that only need migrations/recovery; starts no loops. */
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

  // Re-read settings on every tick so edits apply without a restart. If the
  // stored settings ever become unreadable, keep the boot snapshot running.
  const currentSettings = (): Settings => {
    try {
      return getSettings(db);
    } catch {
      return settings;
    }
  };

  const worker = new JobWorker({ db, deps, settings, bus });
  const scheduler = new JobScheduler({
    db,
    settings: currentSettings,
  });
  const retention = new RetentionRunner({
    db,
    settings: currentSettings,
  });

  if (options.startWorker !== false) {
    // Retention first so expired queued jobs cannot be claimed, then the
    // worker, and finally the scheduler that refills the queue.
    retention.start();
    worker.start();
    scheduler.start();
  }

  return { env, db, settings, bus, worker, scheduler, retention };
}

/**
 * Boots the single in-process runtime: migrate, recover interrupted jobs,
 * prune expired data, and start the worker, scheduler, and daily retention.
 * The promise and the resulting runtime are cached on `globalThis` so Next.js
 * dev reloads and duplicate instrumentation calls share one set of loops and
 * one SQLite handle.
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

/**
 * Stops the scheduler and retention timers, drains in-flight jobs, and clears
 * the singleton. Safe to call more than once; intended for tests/shutdown.
 */
export async function stopRuntime(): Promise<void> {
  const runtime = globals.__updaterRuntime;
  globals.__updaterRuntime = undefined;
  globals.__updaterRuntimeStarting = undefined;

  if (runtime !== undefined) {
    runtime.scheduler.stop();
    runtime.retention.stop();
    await runtime.worker.stop();
  }
}
