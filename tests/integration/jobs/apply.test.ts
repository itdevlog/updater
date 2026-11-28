import { describe, expect, it, vi } from "vitest";

import { createJob } from "@/lib/db/repositories/jobs";
import { getJobLogText } from "@/lib/db/repositories/logs";
import { createServer } from "@/lib/db/repositories/servers";
import {
  getService,
  getServiceRow,
  setServiceState,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import type { CheckResult } from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";
import { executeJob, type JobDeps } from "@/lib/jobs/execute";
import { JobLogWriter } from "@/lib/jobs/log-writer";
import type { LogSink } from "@/lib/ssh/types";
import type { Service } from "@/lib/domain/service";
import { strategyFor } from "@/lib/updaters";
import type { ApplyResult, UpdateStrategy } from "@/lib/updaters/types";

import { createTestDb } from "../../helpers/db";
import { FakeExecutor } from "../../helpers/fake-executor";

const NOW = 9_000;

function createTestServer(db: ReturnType<typeof createTestDb>) {
  return createServer(db, {
    name: "vps-1",
    host: "192.0.2.10",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:abc",
  });
}

function createEnabledSystemdService(
  db: ReturnType<typeof createTestDb>,
  serverId: string,
): Service {
  const service = upsertDiscoveredService(
    db,
    serverId,
    {
      type: "systemd",
      name: "api.service",
      identifier: "api.service",
      path: null,
      config: { unit: "api.service", repoPath: null, updateCommand: "/opt/app/update.sh" },
    },
    NOW,
  ).service;

  return setServiceState(db, service.id, "enabled");
}

function checkResult(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    status: "ok",
    currentVersion: "1.0.0",
    availableVersion: "1.0.0",
    updateAvailable: false,
    details: {},
    ...overrides,
  };
}

function success(): ApplyResult {
  return { success: true, details: {} };
}

interface TestDepsOptions {
  connect?: JobDeps["connect"];
  strategyFor?: JobDeps["strategyFor"];
}

function makeDeps(db: ReturnType<typeof createTestDb>, options: TestDepsOptions = {}): JobDeps {
  return {
    db,
    connect:
      options.connect ??
      (async () => ({
        executor: new FakeExecutor(),
      })),
    scanServer: async () => {
      throw new Error("scanServer should not be called");
    },
    strategyFor:
      options.strategyFor ??
      (() => {
        throw new Error("strategyFor should not be called");
      }),
    settings: DEFAULT_SETTINGS,
    now: () => NOW,
  };
}

function createLog(db: ReturnType<typeof createTestDb>, jobId: string): LogSink {
  return new JobLogWriter(db, jobId, null);
}

function strategyWith(overrides: Partial<UpdateStrategy> = {}): UpdateStrategy {
  return {
    type: "systemd",
    check: async () => checkResult(),
    apply: async () => success(),
    preview: () => [],
    ...overrides,
  };
}

describe("executeJob apply", () => {
  it("applies once with the 1800 s timeout and records lastAppliedAt plus a check", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const service = createEnabledSystemdService(db, server.id);
    const job = createJob(db, { kind: "apply", serverId: server.id, serviceId: service.id });
    const log = createLog(db, job.id);

    const apply = vi.fn(async () => success());
    const check = vi.fn(async () =>
      checkResult({ status: "ok", currentVersion: "2.0.0", availableVersion: "2.0.0" }),
    );
    const deps = makeDeps(db, { strategyFor: () => strategyWith({ apply, check }) });

    await executeJob(deps, job, log);

    expect(apply).toHaveBeenCalledTimes(1);
    const [ctx, appliedService] = apply.mock.calls[0] as unknown as [
      { timeoutMs: number; signal: AbortSignal },
      Service,
    ];
    expect(appliedService.id).toBe(service.id);
    expect(ctx.timeoutMs).toBe(1_800_000);
    expect(ctx.signal.aborted).toBe(false);
    expect(check).toHaveBeenCalledTimes(1);

    expect(getService(db, service.id)).toMatchObject({
      lastAppliedAt: NOW,
      lastCheckedAt: NOW,
      currentVersion: "2.0.0",
    });

    const text = getJobLogText(db, job.id);
    expect(text).toContain("Applying updates");
    expect(text).toContain("Post-apply check");
  });

  it("keeps the apply successful when the best-effort check fails", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const service = createEnabledSystemdService(db, server.id);
    const job = createJob(db, { kind: "apply", serverId: server.id, serviceId: service.id });
    const log = createLog(db, job.id);

    const deps = makeDeps(db, {
      strategyFor: () =>
        strategyWith({
          check: async () => {
            throw new UpdaterError("COMMAND_FAILED", "status probe exploded");
          },
        }),
    });

    await expect(executeJob(deps, job, log)).resolves.toBeUndefined();

    expect(getServiceRow(db, service.id)?.lastAppliedAt).toBe(NOW);
    expect(getJobLogText(db, job.id)).toContain("Post-apply check failed");
    expect(getJobLogText(db, job.id)).toContain("status probe exploded");
  });

  it("fails the job and does not stamp lastAppliedAt when apply reports failure", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const service = createEnabledSystemdService(db, server.id);
    const job = createJob(db, { kind: "apply", serverId: server.id, serviceId: service.id });
    const log = createLog(db, job.id);

    const check = vi.fn(async () => checkResult());
    const deps = makeDeps(db, {
      strategyFor: () =>
        strategyWith({
          apply: async () => ({
            success: false,
            errorCode: "BUILD_FAILED",
            errorMessage: "compile error",
            details: {},
          }),
          check,
        }),
    });

    await expect(executeJob(deps, job, log)).rejects.toMatchObject({
      code: "BUILD_FAILED",
      message: "compile error",
    });

    expect(getServiceRow(db, service.id)?.lastAppliedAt).toBeNull();
    expect(check).not.toHaveBeenCalled();
  });

  it("requires a service on apply jobs", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apply", serverId: server.id });
    const log = createLog(db, job.id);

    await expect(executeJob(makeDeps(db), job, log)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });

  it("rejects an apply job for a service that is no longer enabled", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const service = createEnabledSystemdService(db, server.id);
    setServiceState(db, service.id, "disabled");
    const job = createJob(db, { kind: "apply", serverId: server.id, serviceId: service.id });
    const log = createLog(db, job.id);
    const apply = vi.fn(async () => success());

    const deps = makeDeps(db, { strategyFor: () => strategyWith({ apply }) });

    await expect(executeJob(deps, job, log)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    expect(apply).not.toHaveBeenCalled();
    expect(getServiceRow(db, service.id)?.lastAppliedAt).toBeNull();
  });

  it("runs the real systemd apply strategy and then checks the unit", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const service = createEnabledSystemdService(db, server.id);
    const job = createJob(db, { kind: "apply", serverId: server.id, serviceId: service.id });
    const log = createLog(db, job.id);
    const executor = new FakeExecutor();

    const deps = makeDeps(db, {
      connect: async () => ({ executor }),
      strategyFor,
    });

    await executeJob(deps, job, log);

    expect(getServiceRow(db, service.id)?.lastAppliedAt).toBe(NOW);
    expect(executor.commands).toContain("/opt/app/update.sh");
    expect(executor.commands.some((command) => command.includes("systemctl show"))).toBe(true);
    expect(getJobLogText(db, job.id)).toContain("systemctl restart 'api.service'");
  });
});
