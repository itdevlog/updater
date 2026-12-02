import { afterEach, describe, expect, it } from "vitest";
import { createTestDb } from "../../helpers/db";
import { FakeExecutor } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";
import type { Database } from "@/lib/db";
import { jobs } from "@/lib/db/schema";
import { enqueueJob, getJob } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import {
  getService,
  setServiceState,
  updateServiceConfig,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import { hashCommandPlan, type CommandPlan } from "@/lib/domain/command-plan";
import type { Service } from "@/lib/domain/service";
import { parseJobResult } from "@/lib/domain/job";
import type { ApplyJobPayloadInput } from "@/lib/domain/job";
import { UpdaterError } from "@/lib/errors";
import { executeJob, type JobDeps } from "@/lib/jobs/execute";
import { strategyFor } from "@/lib/updaters";

const NOW = 1_700_000_200_000;
const FINGERPRINT = "SHA256:" + "d".repeat(43);

function gitConfig(overrides: Record<string, unknown> = {}) {
  return {
    repoPath: "/srv/repo",
    branch: "main",
    remote: "origin",
    buildCommand: "npm run build",
    restartCommand: "sudo -n systemctl restart 'api.service'",
    restartKind: "systemd" as const,
    systemdUnit: "api.service",
    composeProject: null,
    ...overrides,
  };
}

describe("executeApply", () => {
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
      name: `apply-server-${hostCounter}`,
      host: `203.0.113.${100 + hostCounter}`,
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: fingerprint,
    });
  }

  function enabledGitService(database: Database, serverId: string): Service {
    const row = upsertDiscoveredService(
      database,
      serverId,
      {
        type: "git",
        name: "repo",
        identifier: "/srv/repo",
        path: "/srv/repo",
        config: gitConfig(),
      },
      NOW,
    ).service;

    return setServiceState(database, row.id, "enabled");
  }

  function planFor(service: Service): CommandPlan {
    return strategyFor(service).buildPlan(service);
  }

  function applyPayload(
    service: Service,
    plan: CommandPlan = planFor(service),
    overrides: Partial<ApplyJobPayloadInput> = {},
  ): ApplyJobPayloadInput {
    return {
      serviceUpdatedAt: service.updatedAt,
      configSnapshot: service.config,
      commandPlan: plan,
      commandPlanHash: hashCommandPlan(plan),
      ...overrides,
    };
  }

  function deps(
    database: Database,
    executor: FakeExecutor,
    overrides: Partial<JobDeps> = {},
  ): JobDeps & { connectCalls: number } {
    let connectCalls = 0;
    const result: JobDeps & { connectCalls: number } = {
      db: database,
      connect: async () => {
        connectCalls += 1;
        return executor;
      },
      scanServer: async () => {
        throw new UpdaterError("NOT_IMPLEMENTED", "scan not used");
      },
      strategyFor,
      now: () => NOW,
      arch: "amd64",
      timeoutMs: 300_000,
      signal: new AbortController().signal,
      ...overrides,
      get connectCalls() {
        return connectCalls;
      },
    };

    return result;
  }

  function enqueueApply(database: Database, service: Service, payload = applyPayload(service)) {
    return enqueueJob(database, {
      kind: "apply",
      serverId: service.serverId,
      serviceId: service.id,
      payload,
    }).job;
  }

  const SUCCESS_COMMANDS = [
    [/status --porcelain=v1/, { stdout: "## main...origin/main\n" }],
    [/pull --ff-only/, { code: 0 }],
    [/bash -lc 'npm run build'/, { code: 0 }],
    [/systemctl restart/, { code: 0 }],
    [/systemctl is-active/, { stdout: "active\n" }],
    [/fetch --prune/, { code: 0 }],
    [/rev-parse --short HEAD/, { stdout: "abc123\n" }],
    [/rev-parse --short @\{u\}/, { stdout: "def456\n" }],
    [/rev-list --left-right/, { stdout: "0\t0\n" }],
    [/git -C .* log /, { stdout: "" }],
  ] as const;

  it("executes the immutable payload plan and sets lastAppliedAt only on success", async () => {
    const database = db();
    const target = server(database);
    const service = enabledGitService(database, target.id);
    const plan = planFor(service);
    const job = enqueueApply(database, service, applyPayload(service, plan));
    const executor = new FakeExecutor({
      commands: SUCCESS_COMMANDS.map((rule) => [...rule] as const),
    });
    const dependencies = deps(database, executor);

    const result = await executeJob(dependencies, job, new FakeLogSink());

    expect(result).toMatchObject({ remoteChange: "confirmed" });
    expect(result?.recheck).toMatchObject({ performed: true, ok: true });
    expect(dependencies.connectCalls).toBe(1);
    expect(executor.commands).toEqual(
      expect.arrayContaining(plan.steps.map((step) => step.command)),
    );
    expect(getService(database, service.id)).toMatchObject({
      lastAppliedAt: NOW,
      status: "ok",
      currentVersion: "abc123",
      availableVersion: "def456",
      updateAvailable: false,
      lastCheckedAt: NOW,
    });
  });

  it("does not set lastAppliedAt when the build fails after a successful pull", async () => {
    const database = db();
    const target = server(database);
    const service = enabledGitService(database, target.id);
    const job = enqueueApply(database, service);
    const executor = new FakeExecutor({
      commands: [
        [/status --porcelain=v1/, { stdout: "" }],
        [/pull --ff-only/, { code: 0 }],
        [/bash -lc 'npm run build'/, { code: 1, stderr: "build failed" }],
      ],
    });

    await expect(
      executeJob(deps(database, executor), job, new FakeLogSink()),
    ).rejects.toMatchObject({ code: "BUILD_FAILED" });

    expect(getService(database, service.id).lastAppliedAt).toBeNull();
    const stored = getJob(database, job.id);
    expect(stored?.status).toBe("queued");
    const result = parseJobResult(stored?.result);
    expect(result).toMatchObject({
      phase: "mutate",
      remoteChange: "confirmed",
      errorCode: "BUILD_FAILED",
    });
    expect(result?.recheck).toMatchObject({ performed: true });
  });

  it("persists a failed recheck separately without replacing the primary failure", async () => {
    const database = db();
    const target = server(database);
    const service = enabledGitService(database, target.id);
    const job = enqueueApply(database, service);
    const executor = new FakeExecutor({
      commands: [
        [/status --porcelain=v1/, { stdout: "" }],
        [/pull --ff-only/, { code: 0 }],
        [/bash -lc 'npm run build'/, { code: 1, stderr: "build failed" }],
        [
          /fetch --prune/,
          () => {
            throw new Error("connection lost during recheck");
          },
        ],
      ],
    });

    await expect(
      executeJob(deps(database, executor), job, new FakeLogSink()),
    ).rejects.toMatchObject({ code: "BUILD_FAILED" });

    const result = parseJobResult(getJob(database, job.id)?.result);
    expect(result).toMatchObject({
      phase: "mutate",
      remoteChange: "confirmed",
      errorCode: "BUILD_FAILED",
    });
    expect(result?.recheck).toMatchObject({ performed: true, ok: false });
    expect(getService(database, service.id)).toMatchObject({
      lastAppliedAt: null,
      status: "unknown",
      lastCheckedAt: null,
    });
  });

  it("fails with PREVIEW_STALE without connecting when the config changed after enqueue", async () => {
    const database = db();
    const target = server(database);
    const service = enabledGitService(database, target.id);
    const job = enqueueApply(database, service);
    updateServiceConfig(database, service.id, gitConfig({ buildCommand: "npm run build:other" }));
    const executor = new FakeExecutor();
    const dependencies = deps(database, executor);

    await expect(executeJob(dependencies, job, new FakeLogSink())).rejects.toMatchObject({
      code: "PREVIEW_STALE",
    });

    expect(dependencies.connectCalls).toBe(0);
    expect(executor.commands).toEqual([]);
    expect(getService(database, service.id).lastAppliedAt).toBeNull();
  });

  it("fails with PREVIEW_STALE without connecting when serviceUpdatedAt is stale", async () => {
    const database = db();
    const target = server(database);
    const service = enabledGitService(database, target.id);
    const job = enqueueApply(
      database,
      service,
      applyPayload(service, planFor(service), { serviceUpdatedAt: service.updatedAt - 1 }),
    );
    const executor = new FakeExecutor();
    const dependencies = deps(database, executor);

    await expect(executeJob(dependencies, job, new FakeLogSink())).rejects.toMatchObject({
      code: "PREVIEW_STALE",
    });
    expect(dependencies.connectCalls).toBe(0);
    expect(executor.commands).toEqual([]);
  });

  it("fails with PREVIEW_STALE without connecting when the plan hash does not match", async () => {
    const database = db();
    const target = server(database);
    const service = enabledGitService(database, target.id);
    const job = enqueueApply(
      database,
      service,
      applyPayload(service, planFor(service), { commandPlanHash: "0".repeat(64) }),
    );
    const executor = new FakeExecutor();
    const dependencies = deps(database, executor);

    await expect(executeJob(dependencies, job, new FakeLogSink())).rejects.toMatchObject({
      code: "PREVIEW_STALE",
    });
    expect(dependencies.connectCalls).toBe(0);
    expect(executor.commands).toEqual([]);
  });

  it("fails with PREVIEW_STALE without connecting when the service is no longer enabled", async () => {
    const database = db();
    const target = server(database);
    const service = enabledGitService(database, target.id);
    const job = enqueueApply(database, service);
    setServiceState(database, service.id, "disabled");
    const executor = new FakeExecutor();
    const dependencies = deps(database, executor);

    await expect(executeJob(dependencies, job, new FakeLogSink())).rejects.toMatchObject({
      code: "PREVIEW_STALE",
    });
    expect(dependencies.connectCalls).toBe(0);
    expect(executor.commands).toEqual([]);
  });

  it("fails with PREVIEW_STALE before connecting when another active job conflicts", async () => {
    const database = db();
    const target = server(database);
    const service = enabledGitService(database, target.id);
    const job = enqueueApply(database, service);
    database
      .insert(jobs)
      .values({
        id: "conflicting-check",
        kind: "check",
        serverId: target.id,
        serviceId: service.id,
        status: "queued",
        createdAt: NOW + 1,
      })
      .run();
    const executor = new FakeExecutor();
    const dependencies = deps(database, executor);

    await expect(executeJob(dependencies, job, new FakeLogSink())).rejects.toMatchObject({
      code: "PREVIEW_STALE",
    });

    expect(dependencies.connectCalls).toBe(0);
    expect(executor.commands).toEqual([]);
    expect(getService(database, service.id).lastAppliedAt).toBeNull();
  });

  it("fails with HOST_KEY_UNCONFIRMED and performs zero SSH auth or commands", async () => {
    const database = db();
    const target = server(database, null);
    const service = enabledGitService(database, target.id);
    const job = enqueueApply(database, service);
    const executor = new FakeExecutor();
    const dependencies = deps(database, executor);

    await expect(executeJob(dependencies, job, new FakeLogSink())).rejects.toMatchObject({
      code: "HOST_KEY_UNCONFIRMED",
    });

    expect(dependencies.connectCalls).toBe(0);
    expect(executor.commands).toEqual([]);
    expect(getService(database, service.id).lastAppliedAt).toBeNull();
  });

  it("rejects a container apply before connecting because containers are read-only", async () => {
    const database = db();
    const target = server(database);
    const row = upsertDiscoveredService(
      database,
      target.id,
      {
        type: "container",
        name: "web",
        identifier: "web",
        path: null,
        config: { containerName: "web", image: "nginx:latest" },
      },
      NOW,
    ).service;
    const service = setServiceState(database, row.id, "enabled");
    const plan: CommandPlan = { version: 1, steps: [] };
    const job = enqueueApply(
      database,
      service,
      applyPayload(service, plan, { commandPlanHash: hashCommandPlan(plan) }),
    );
    const executor = new FakeExecutor();
    const dependencies = deps(database, executor);

    await expect(executeJob(dependencies, job, new FakeLogSink())).rejects.toMatchObject({
      code: "APPLY_NOT_SUPPORTED",
    });

    expect(dependencies.connectCalls).toBe(0);
    expect(executor.commands).toEqual([]);
  });
});
