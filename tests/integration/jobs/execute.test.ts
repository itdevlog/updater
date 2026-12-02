import { afterEach, describe, expect, it } from "vitest";
import { createTestDb } from "../../helpers/db";
import { FakeExecutor } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";
import type { Database } from "@/lib/db";
import { enqueueJob, getJob } from "@/lib/db/repositories/jobs";
import { getServer, setServerCheckTimes, createServer } from "@/lib/db/repositories/servers";
import { services } from "@/lib/db/schema";
import {
  getService,
  setServiceState,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import type { CommandPlan } from "@/lib/domain/command-plan";
import type { Service } from "@/lib/domain/service";
import type { CheckResult, ServiceStatus } from "@/lib/domain/types";
import type { ScanResult } from "@/lib/discovery/types";
import { UpdaterError } from "@/lib/errors";
import { executeJob, type JobDeps } from "@/lib/jobs/execute";
import type { ExecContext } from "@/lib/ssh/types";
import type { UpdateStrategy } from "@/lib/updaters/types";

const NOW = 1_700_000_100_000;
const FINGERPRINT = "SHA256:" + "c".repeat(43);

const PLAN: CommandPlan = {
  version: 1,
  steps: [
    {
      phase: "mutate",
      command: "true",
      mutating: true,
      stopOnFailure: true,
      labelKey: "apply.pull",
    },
  ],
};

function okCheck(status: ServiceStatus = "ok"): CheckResult {
  return {
    status,
    currentVersion: "1.0.0",
    availableVersion: null,
    updateAvailable: status === "update_available",
    details: {},
  };
}

function scanResult(): ScanResult {
  return {
    candidates: [
      {
        type: "compose",
        name: "demo",
        identifier: "demo",
        path: "/srv/demo",
        config: {
          projectName: "demo",
          configFiles: ["/srv/demo/compose.yml"],
          workdir: "/srv/demo",
          buildServices: [],
        },
      },
    ],
    coverage: {
      compose: { status: "complete" },
      container: { status: "complete" },
      systemd: { status: "complete" },
      git: { status: "partial", roots: ["/srv"] },
    },
    warnings: ["git: unreadable root"],
    environment: {
      osName: "Debian",
      osVersion: "12",
      dockerVersion: "27.0.0",
      composeVersion: "2.29.0",
      systemdAvailable: true,
      aptAvailable: true,
    },
  };
}

function strategy(service: Service, check: () => Promise<CheckResult>): UpdateStrategy {
  return {
    type: service.type,
    check,
    buildPlan: () => PLAN,
    preview: () => [],
    apply: async () => {
      throw new UpdaterError("NOT_IMPLEMENTED", "not used");
    },
  };
}

describe("executeJob", () => {
  const databases: Database[] = [];
  let hostCounter = 0;

  afterEach(() => {
    for (const db of databases.splice(0)) {
      db.$client.close();
    }
  });

  function db(): Database {
    const database = createTestDb();
    databases.push(database);
    return database;
  }

  function server(database: Database, fingerprint: string | null = FINGERPRINT) {
    hostCounter += 1;
    return createServer(database, {
      name: `server-${hostCounter}`,
      host: `203.0.113.${hostCounter}`,
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: fingerprint,
    });
  }

  function service(
    database: Database,
    serverId: string,
    identifier: string,
    type: "compose" | "git" = "compose",
  ): Service {
    const candidate =
      type === "compose"
        ? {
            type: "compose" as const,
            name: identifier,
            identifier,
            path: `/srv/${identifier}`,
            config: {
              projectName: identifier,
              configFiles: [`/srv/${identifier}/compose.yml`],
              workdir: `/srv/${identifier}`,
              buildServices: [],
            },
          }
        : {
            type: "git" as const,
            name: identifier,
            identifier,
            path: `/srv/${identifier}`,
            config: {
              repoPath: `/srv/${identifier}`,
              branch: "main",
              remote: "origin",
              buildCommand: null,
              restartCommand: null,
              restartKind: null,
              systemdUnit: null,
              composeProject: null,
            },
          };

    const row = upsertDiscoveredService(database, serverId, candidate, NOW).service;
    return setServiceState(database, row.id, "enabled");
  }

  function deps(
    database: Database,
    overrides: Partial<JobDeps> & { executor?: FakeExecutor } = {},
  ): JobDeps {
    const returned: JobDeps = {
      db: database,
      connect: async () => {
        if (overrides.executor === undefined) {
          throw new UpdaterError("SSH_CONNECT_FAILED", "connect not configured");
        }
        return overrides.executor;
      },
      scanServer: async () => scanResult(),
      strategyFor: (target) => strategy(target, async () => okCheck()),
      now: () => NOW,
      arch: "amd64",
      timeoutMs: 300_000,
      signal: new AbortController().signal,
    };

    return { ...returned, ...overrides };
  }

  it("persists scan coverage and warnings, updates the server, and closes the executor", async () => {
    const database = db();
    const target = server(database);
    const executor = new FakeExecutor();
    let scannedServerId: string | null = null;
    let scanSignal: AbortSignal | undefined;

    const job = enqueueJob(database, { kind: "scan", serverId: target.id }).job;
    const result = await executeJob(
      deps(database, {
        executor,
        connect: async (connected, signal) => {
          scannedServerId = connected.id;
          scanSignal = signal;
          return executor;
        },
        scanServer: async (ctx) => {
          expect(ctx.arch).toBe("amd64");
          return scanResult();
        },
      }),
      job,
      new FakeLogSink(),
    );

    expect(scannedServerId).toBe(target.id);
    expect(scanSignal?.aborted).toBe(false);
    expect(result).toMatchObject({
      warnings: ["git: unreadable root"],
      counts: { created: 1, updated: 0, missing: 0 },
    });
    expect(result?.coverage).toMatchObject({
      git: { status: "partial", roots: ["/srv"] },
    });
    expect(result?.candidates).toHaveLength(1);
    expect(executor.closed).toBe(true);

    const storedServer = getServer(database, target.id);
    expect(storedServer).toMatchObject({
      status: "online",
      lastSeenAt: NOW,
      lastError: null,
      osName: "Debian",
    });
    expect(database.select().from(services).all().length).toBeGreaterThan(0);
  });

  it("closes the scan executor when the scan is aborted", async () => {
    const database = db();
    const target = server(database);
    const executor = new FakeExecutor();
    const controller = new AbortController();
    let started: () => void = () => {};
    const scanStarted = new Promise<void>((resolve) => {
      started = resolve;
    });

    const job = enqueueJob(database, { kind: "scan", serverId: target.id }).job;
    const execution = executeJob(
      deps(database, {
        executor,
        signal: controller.signal,
        scanServer: async (ctx: ExecContext) => {
          started();
          return new Promise<ScanResult>((_resolve, reject) => {
            ctx.signal.addEventListener("abort", () => reject(new Error("aborted")));
          });
        },
      }),
      job,
      new FakeLogSink(),
    );

    await scanStarted;
    controller.abort();
    await expect(execution).rejects.toThrow("aborted");
    expect(executor.closed).toBe(true);
  });

  it("runs a server-wide check with structured partial item results and timestamps", async () => {
    const database = db();
    const target = server(database);
    const executor = new FakeExecutor();
    const good = service(database, target.id, "good");
    const bad = service(database, target.id, "bad", "git");

    const job = enqueueJob(database, { kind: "check", serverId: target.id }).job;
    const result = await executeJob(
      deps(database, {
        executor,
        strategyFor: (targetService) =>
          strategy(targetService, async () => {
            if (targetService.id === bad.id) {
              throw new UpdaterError("COMMAND_FAILED", "check exploded");
            }
            return okCheck("update_available");
          }),
      }),
      job,
      new FakeLogSink(),
    );

    expect(result).toMatchObject({
      partial: true,
      counts: {
        total: 2,
        succeeded: 1,
        failed: 1,
        update_available: 1,
        error: 1,
      },
    });
    expect(result?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ serviceId: good.id, status: "update_available" }),
        expect.objectContaining({
          serviceId: bad.id,
          status: "error",
          errorCode: "COMMAND_FAILED",
        }),
      ]),
    );

    expect(getService(database, good.id).status).toBe("update_available");
    expect(getService(database, bad.id).status).toBe("error");
    expect(getServer(database, target.id)).toMatchObject({
      status: "online",
      lastCheckAt: NOW,
      lastSuccessfulCheckAt: null,
    });
  });

  it("sets lastSuccessfulCheckAt only after a fully successful complete check", async () => {
    const database = db();
    const target = server(database);
    const executor = new FakeExecutor();
    service(database, target.id, "one");
    service(database, target.id, "two", "git");

    const job = enqueueJob(database, { kind: "check", serverId: target.id }).job;
    const result = await executeJob(
      deps(database, {
        executor,
        strategyFor: (targetService) => strategy(targetService, async () => okCheck()),
      }),
      job,
      new FakeLogSink(),
    );

    expect(result).toMatchObject({
      partial: false,
      counts: { total: 2, succeeded: 2, failed: 0 },
    });
    expect(getServer(database, target.id)).toMatchObject({
      status: "online",
      lastCheckAt: NOW,
      lastCheckCompletedAt: NOW,
      lastCheckErrorAt: null,
      lastSuccessfulCheckAt: NOW,
    });
  });

  it("does not treat an unknown item as a fully successful server-wide check", async () => {
    const database = db();
    const target = server(database);
    const executor = new FakeExecutor();
    const uncertain = service(database, target.id, "uncertain");
    service(database, target.id, "good");

    const job = enqueueJob(database, { kind: "check", serverId: target.id }).job;
    const result = await executeJob(
      deps(database, {
        executor,
        strategyFor: (targetService) =>
          strategy(targetService, async () =>
            targetService.id === uncertain.id ? okCheck("unknown") : okCheck("ok"),
          ),
      }),
      job,
      new FakeLogSink(),
    );

    expect(result).toMatchObject({
      partial: true,
      counts: { total: 2, succeeded: 1, unknown: 1, failed: 0 },
    });
    expect(getServer(database, target.id)).toMatchObject({
      lastCheckAt: NOW,
      lastCheckCompletedAt: NOW,
      lastCheckErrorAt: null,
      lastSuccessfulCheckAt: null,
    });
  });

  it("records a completed attempt and a failure marker for a server-wide error item", async () => {
    const database = db();
    const target = server(database);
    const executor = new FakeExecutor();
    service(database, target.id, "bad");

    const job = enqueueJob(database, { kind: "check", serverId: target.id }).job;
    await executeJob(
      deps(database, {
        executor,
        strategyFor: (targetService) =>
          strategy(targetService, async () => {
            throw new UpdaterError("COMMAND_FAILED", "check failed");
          }),
      }),
      job,
      new FakeLogSink(),
    );

    expect(getServer(database, target.id)).toMatchObject({
      lastCheckAt: NOW,
      lastCheckCompletedAt: NOW,
      lastCheckErrorAt: NOW,
      lastSuccessfulCheckAt: null,
    });
  });

  it("does not record completion for an aborted server-wide attempt", async () => {
    const database = db();
    const target = server(database);
    const controller = new AbortController();
    controller.abort();

    const job = enqueueJob(database, { kind: "check", serverId: target.id }).job;
    await expect(
      executeJob(deps(database, { signal: controller.signal }), job, new FakeLogSink()),
    ).rejects.toBeInstanceOf(UpdaterError);

    expect(getServer(database, target.id)).toMatchObject({
      lastCheckCompletedAt: null,
      lastCheckErrorAt: null,
      lastSuccessfulCheckAt: null,
    });
  });

  it("performs a single-service check without touching server-wide success timestamps", async () => {
    const database = db();
    const target = server(database);
    setServerCheckTimes(database, target.id, {
      lastCheckAt: NOW - 20_000,
      lastSuccessfulCheckAt: NOW - 10_000,
    });
    const executor = new FakeExecutor();
    const only = service(database, target.id, "only");

    const job = enqueueJob(database, {
      kind: "check",
      serverId: target.id,
      serviceId: only.id,
    }).job;
    const result = await executeJob(deps(database, { executor }), job, new FakeLogSink());

    expect(result).toMatchObject({ partial: false, counts: { total: 1, succeeded: 1 } });
    expect(getServer(database, target.id)).toMatchObject({
      status: "online",
      lastCheckAt: NOW - 20_000,
      lastSuccessfulCheckAt: NOW - 10_000,
    });
    expect(getService(database, only.id).status).toBe("ok");
  });

  it("records lastCheckAt and an offline server when the connection fails", async () => {
    const database = db();
    const target = server(database);
    const job = enqueueJob(database, { kind: "check", serverId: target.id }).job;

    await expect(
      executeJob(
        deps(database, {
          connect: async () => {
            throw new UpdaterError("SSH_CONNECT_FAILED", "connection refused");
          },
        }),
        job,
        new FakeLogSink(),
      ),
    ).rejects.toMatchObject({ code: "SSH_CONNECT_FAILED" });

    const stored = getServer(database, target.id);
    expect(stored).toMatchObject({
      status: "offline",
      lastCheckAt: NOW,
      lastCheckCompletedAt: NOW,
      lastCheckErrorAt: NOW,
    });
    expect(stored?.lastError).toContain("connection refused");
    expect(stored?.lastSuccessfulCheckAt).toBeNull();
  });

  it.each(["scan", "check"] as const)(
    "fails a %s before connect when the fingerprint is unconfirmed",
    async (kind) => {
      const database = db();
      const target = server(database, null);
      const executor = new FakeExecutor();
      let connectCalls = 0;
      let authAttempts = 0;

      const job = enqueueJob(database, { kind, serverId: target.id }).job;

      await expect(
        executeJob(
          deps(database, {
            executor,
            connect: async () => {
              connectCalls += 1;
              authAttempts += 1;
              return executor;
            },
          }),
          job,
          new FakeLogSink(),
        ),
      ).rejects.toMatchObject({ code: "HOST_KEY_UNCONFIRMED" });

      expect(connectCalls).toBe(0);
      expect(authAttempts).toBe(0);
      expect(executor.commands).toEqual([]);
      expect(getJob(database, job.id)?.status).toBe("queued");
    },
  );

  it("runs apt_check through the real apt implementation instead of a stub", async () => {
    const database = db();
    const target = server(database);
    const executor = new FakeExecutor({
      commands: [
        [/sudo -n true/, { code: 0 }],
        [/apt-get update/, { code: 0 }],
        [/apt-get -s upgrade/, { stdout: "Inst curl [1.0] (1.1 Debian:12/stable [amd64])\n" }],
        [/reboot-required/, { code: 1 }],
      ],
    });

    const aptCheck = enqueueJob(database, { kind: "apt_check", serverId: target.id }).job;
    const result = await executeJob(deps(database, { executor }), aptCheck, new FakeLogSink());

    expect(result?.packages).toHaveLength(1);
    expect(getServer(database, target.id)).toMatchObject({
      lastAptCheckAt: NOW,
      lastAptCompletedAt: NOW,
      lastAptErrorAt: null,
      packagesCheckedAt: NOW,
      rebootRequired: false,
    });
  });

  it("records a completed apt attempt with a failure marker without replacing the snapshot", async () => {
    const database = db();
    const target = server(database);
    const executor = new FakeExecutor({
      commands: [
        [/sudo -n true/, { code: 0 }],
        [/apt-get update/, { code: 100, stderr: "E: could not update" }],
      ],
    });

    const aptCheck = enqueueJob(database, { kind: "apt_check", serverId: target.id }).job;
    await expect(
      executeJob(deps(database, { executor }), aptCheck, new FakeLogSink()),
    ).rejects.toMatchObject({ code: "APT_FAILED" });

    expect(getServer(database, target.id)).toMatchObject({
      lastAptCheckAt: NOW,
      lastAptCompletedAt: NOW,
      lastAptErrorAt: NOW,
      packagesCheckedAt: null,
    });
  });
});
