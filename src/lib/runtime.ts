import { loadEnv, type AppEnv } from "@/lib/config/env";
import { getDb, migrateDatabase, type Database } from "@/lib/db";
import { createLogger, getLogger, setLogger } from "@/lib/logger";
import { recoverRunningJobs } from "@/lib/db/repositories/jobs";
import { getSettings } from "@/lib/db/repositories/settings";
import type { Settings } from "@/lib/domain/settings";
import { scanServer } from "@/lib/discovery";
import { strategyFor } from "@/lib/updaters";
import { connectServer } from "@/lib/ssh/connection";
import { createKeyPassphraseResolver } from "@/lib/ssh/key-passphrase";
import { resolveServerPassword } from "@/lib/ssh/server-password";
import type { RemoteExecutor } from "@/lib/ssh/types";
import type { JobDeps } from "./jobs/execute";
import type { JobLogBus } from "./jobs/bus";
import { startRetention } from "./jobs/retention";
import { startScheduler } from "./jobs/scheduler";
import { JobWorker, type JobRun, type JobWorkerSettings } from "./jobs/worker";

const RUNTIME_KEY = Symbol.for("updater.app-runtime");

export interface AppRuntime {
  env: AppEnv;
  db: Database;
  worker: JobWorker;
  stop(): Promise<void>;
}

export interface StartRuntimeWorkerOptions {
  deps?: JobDeps;
  settings?: JobWorkerSettings;
  run?: JobRun;
  now?: () => number;
  bus?: JobLogBus;
}

export interface StartRuntimeSchedulerOptions {
  settings?: Settings | (() => Settings);
  now?: () => number;
  intervalMs?: number;
}

export interface StartRuntimeRetentionOptions {
  settings?: Settings | (() => Settings);
  now?: () => number;
  intervalMs?: number;
}

export interface StartRuntimeOptions {
  env?: AppEnv;
  db?: Database;
  worker?: StartRuntimeWorkerOptions;
  /** Pass `false` to disable the scheduler in a test or maintenance process. */
  scheduler?: StartRuntimeSchedulerOptions | false;
  /** Pass `false` to disable retention in a test or maintenance process. */
  retention?: StartRuntimeRetentionOptions | false;
}

interface RuntimeGlobal {
  [RUNTIME_KEY]?: AppRuntime;
}

let starting: Promise<AppRuntime> | undefined;

/**
 * Initializes the single-process runtime in a strict order: env, database,
 * migrations, recovery, then the worker, scheduler, and retention.
 */
export async function startRuntime(options: StartRuntimeOptions = {}): Promise<AppRuntime> {
  const existing = getRuntime();
  if (existing !== undefined) {
    return existing;
  }
  if (starting !== undefined) {
    return starting;
  }

  starting = createRuntime(options).finally(() => {
    starting = undefined;
  });

  return starting;
}

export function getRuntime(): AppRuntime | undefined {
  return (globalThis as RuntimeGlobal)[RUNTIME_KEY];
}

/** Test-only seam; production never needs to tear the singleton down. */
export function resetRuntimeForTests(): void {
  delete (globalThis as RuntimeGlobal)[RUNTIME_KEY];
  starting = undefined;
}

async function createRuntime(options: StartRuntimeOptions): Promise<AppRuntime> {
  const env = options.env ?? loadEnv();
  setLogger(createLogger(env.logLevel));
  const db = options.db ?? getDb();
  const now = options.worker?.now ?? (() => Date.now());

  migrateDatabase(db, env.migrationsDir);
  recoverRunningJobs(db, now());

  const deps = options.worker?.deps ?? createDefaultDeps(db, env);
  const worker = new JobWorker({
    db,
    deps,
    settings: options.worker?.settings ?? getSettings(db),
    run: options.worker?.run,
    now,
    bus: options.worker?.bus,
  });

  worker.start();

  let schedulerStop: (() => void) | undefined;
  let retentionStop: (() => void) | undefined;

  try {
    schedulerStop =
      options.scheduler === false
        ? () => undefined
        : startScheduler({
            db,
            settings: options.scheduler?.settings ?? (() => getSettings(db)),
            now: options.scheduler?.now ?? now,
            intervalMs: options.scheduler?.intervalMs,
          });

    retentionStop =
      options.retention === false
        ? () => undefined
        : startRetention({
            db,
            settings: options.retention?.settings ?? (() => getSettings(db)),
            now: options.retention?.now ?? now,
            intervalMs: options.retention?.intervalMs,
          });
  } catch (error) {
    getLogger().error(
      { event: "runtime.bootstrap_failed", error: errorMessage(error) },
      "runtime bootstrap failed",
    );
    retentionStop?.();
    schedulerStop?.();
    try {
      await worker.stop();
    } catch (stopError) {
      getLogger().error(
        { event: "runtime.cleanup_failed", error: errorMessage(stopError) },
        "runtime cleanup failed",
      );
    }
    throw error;
  }

  const runtime: AppRuntime = {
    env,
    db,
    worker,
    stop: async () => {
      schedulerStop?.();
      retentionStop?.();
      await worker.stop();
      if (getRuntime() === runtime) {
        resetRuntimeForTests();
      }
    },
  };

  (globalThis as RuntimeGlobal)[RUNTIME_KEY] = runtime;

  return runtime;
}

export function createDefaultDeps(db: Database, env: AppEnv): JobDeps {
  const settings = getSettings(db);
  const keyPassphrase = createKeyPassphraseResolver(db, env.keyEncryptionSecret);

  return {
    db,
    connect: async (server, signal): Promise<RemoteExecutor> => {
      const password = resolveServerPassword(server, env.keyEncryptionSecret);
      const connection = await connectServer(
        {
          host: server.host,
          port: server.port,
          username: server.username,
          authMethod: server.authMethod === "password" ? "password" : "key",
          keyFile: server.keyFile,
          ...(password === undefined ? {} : { password }),
          hostKeyFingerprint: server.hostKeyFingerprint ?? "",
        },
        { keysDir: env.keysDir, keyPassphrase },
        signal,
      );

      return connection.executor;
    },
    scanServer,
    strategyFor,
    settings: {
      scanRoots: settings.scanRoots,
      scanMaxDepth: settings.scanMaxDepth,
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
