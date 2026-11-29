import { describe, expect, it } from "vitest";

import { createTestDb } from "../../helpers/db";
import { FakeExecutor } from "../../helpers/fake-executor";

import { createJob } from "@/lib/db/repositories/jobs";
import { createServer, getServer } from "@/lib/db/repositories/servers";
import {
  getService,
  getServiceRow,
  setServiceState,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import type { CheckResult } from "@/lib/domain/types";
import type { ScanResult } from "@/lib/discovery/types";
import { UpdaterError } from "@/lib/errors";
import { executeJob, type JobDeps } from "@/lib/jobs/execute";
import { JobLogWriter } from "@/lib/jobs/log-writer";
import { getJobLogText } from "@/lib/db/repositories/logs";
import type { LogSink } from "@/lib/ssh/types";
import type { ServerRow } from "@/lib/db/repositories/servers";
import type { UpdateStrategy } from "@/lib/updaters/types";

const NOW = 5_000;

function createTestServer(db: ReturnType<typeof createTestDb>): ServerRow {
  return createServer(db, {
    name: "vps-1",
    host: "192.0.2.10",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:abc",
  });
}

function emptyScan(overrides: Partial<ScanResult> = {}): ScanResult {
  return {
    candidates: [],
    warnings: [],
    environment: {
      os: { name: "Debian", version: "12" },
      dockerVersion: null,
      composeVersion: null,
      systemdAvailable: true,
      aptAvailable: true,
    },
    steps: { compose: false, containers: false, systemd: true, git: true },
    ...overrides,
  };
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

function strategyWith(check: UpdateStrategy["check"]): UpdateStrategy {
  return {
    type: "systemd",
    check,
    apply: async () => ({
      success: false,
      errorCode: "NOT_IMPLEMENTED",
      errorMessage: "not used",
      details: {},
    }),
    preview: () => [],
  };
}

interface TestDepsOptions {
  connect?: JobDeps["connect"];
  scanServer?: JobDeps["scanServer"];
  strategyFor?: JobDeps["strategyFor"];
  now?: () => number;
}

function makeDeps(db: ReturnType<typeof createTestDb>, options: TestDepsOptions = {}): JobDeps {
  return {
    db,
    connect:
      options.connect ??
      (async () => ({
        executor: new FakeExecutor(),
      })),
    scanServer: options.scanServer ?? (async () => emptyScan()),
    strategyFor:
      options.strategyFor ??
      (() => {
        throw new Error("strategyFor should not be called");
      }),
    settings: DEFAULT_SETTINGS,
    now: options.now ?? (() => NOW),
  };
}

function createLog(db: ReturnType<typeof createTestDb>, jobId: string): LogSink {
  return new JobLogWriter(db, jobId, null);
}

async function createService(
  db: ReturnType<typeof createTestDb>,
  serverId: string,
  identifier: string,
  state: "enabled" | "disabled",
) {
  const service = upsertDiscoveredService(
    db,
    serverId,
    {
      type: "systemd",
      name: identifier,
      identifier,
      path: null,
      config: { unit: identifier, repoPath: null, updateCommand: null },
    },
    NOW,
  ).service;

  return setServiceState(db, service.id, state);
}

function createEnabledService(
  db: ReturnType<typeof createTestDb>,
  serverId: string,
  identifier: string,
) {
  return createService(db, serverId, identifier, "enabled");
}

function createDisabledService(
  db: ReturnType<typeof createTestDb>,
  serverId: string,
  identifier: string,
) {
  return createService(db, serverId, identifier, "disabled");
}

describe("executeJob scan", () => {
  it("scans, persists candidates, and treats warnings as non-fatal", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "scan", serverId: server.id });
    const log = createLog(db, job.id);
    let receivedOptions: unknown;

    const deps = makeDeps(db, {
      scanServer: async (ctx, options) => {
        receivedOptions = options;
        expect(ctx.executor).toBeInstanceOf(FakeExecutor);
        expect(ctx.signal.aborted).toBe(false);
        return emptyScan({ warnings: ["docker unavailable", "git depth limited"] });
      },
    });

    await executeJob(deps, job, log);

    expect(receivedOptions).toEqual({
      scanRoots: DEFAULT_SETTINGS.scanRoots,
      scanMaxDepth: DEFAULT_SETTINGS.scanMaxDepth,
    });
    expect(getServer(db, server.id)).toMatchObject({
      status: "online",
      lastSeenAt: NOW,
      lastError: null,
      osName: "Debian",
      systemdAvailable: true,
    });

    const text = getJobLogText(db, job.id);
    expect(text).toContain("docker unavailable");
    expect(text).toContain("git depth limited");
  });

  it("re-evaluates live settings for the scan roots of each job", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const receivedOptions: Array<{ scanRoots: string[]; scanMaxDepth: number }> = [];
    let current = { ...DEFAULT_SETTINGS, scanRoots: ["/opt/first"], scanMaxDepth: 2 };

    const deps: JobDeps = {
      ...makeDeps(db, {
        scanServer: async (_ctx, options) => {
          receivedOptions.push(options);
          return emptyScan();
        },
      }),
      settings: () => current,
    };

    const first = createJob(db, { kind: "scan", serverId: server.id });
    await executeJob(deps, first, createLog(db, first.id));

    current = { ...current, scanRoots: ["/srv/second"], scanMaxDepth: 3 };
    const second = createJob(db, { kind: "scan", serverId: server.id });
    await executeJob(deps, second, createLog(db, second.id));

    expect(receivedOptions).toEqual([
      { scanRoots: ["/opt/first"], scanMaxDepth: 2 },
      { scanRoots: ["/srv/second"], scanMaxDepth: 3 },
    ]);
  });

  it("fails the job and marks the server offline when the connection fails", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "scan", serverId: server.id });
    const log = createLog(db, job.id);

    const deps = makeDeps(db, {
      connect: async () => {
        throw new UpdaterError("SSH_CONNECT_FAILED", "connection refused");
      },
    });

    await expect(executeJob(deps, job, log)).rejects.toMatchObject({
      code: "SSH_CONNECT_FAILED",
    });
    expect(getServer(db, server.id)).toMatchObject({
      status: "offline",
      lastError: "connection refused",
    });
  });

  it("rejects scans for servers without a confirmed fingerprint", async () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "vps-1",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: null,
    });
    const job = createJob(db, { kind: "scan", serverId: server.id });
    const log = createLog(db, job.id);

    await expect(executeJob(makeDeps(db), job, log)).rejects.toMatchObject({
      code: "HOST_KEY_UNCONFIRMED",
    });
  });
});

describe("executeJob check", () => {
  it("checks every enabled service and keeps going after one strategy error", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const good = await createEnabledService(db, server.id, "good.service");
    const bad = await createEnabledService(db, server.id, "bad.service");
    const skipped = await createDisabledService(db, server.id, "disabled.service");
    const job = createJob(db, { kind: "check", serverId: server.id });
    const log = createLog(db, job.id);
    const checked: string[] = [];

    const deps = makeDeps(db, {
      now: () => NOW,
      strategyFor: (service) => {
        checked.push(service.id);
        if (service.id === bad.id) {
          return strategyWith(async () => {
            throw new UpdaterError("COMMAND_FAILED", "unit exploded");
          });
        }
        return strategyWith(async () =>
          checkResult({
            status: "update_available",
            availableVersion: "2.0.0",
            updateAvailable: true,
          }),
        );
      },
    });

    await executeJob(deps, job, log);

    expect(new Set(checked)).toEqual(new Set([good.id, bad.id]));
    expect(checked).not.toContain(skipped.id);
    expect(getServiceRow(db, skipped.id)?.lastCheckedAt).toBeNull();
    expect(getService(db, good.id)).toMatchObject({
      status: "update_available",
      availableVersion: "2.0.0",
      updateAvailable: true,
      lastCheckedAt: NOW,
      lastError: null,
    });
    expect(getService(db, bad.id)).toMatchObject({
      status: "error",
      lastCheckedAt: NOW,
      lastError: "unit exploded",
    });
    expect(getServer(db, server.id)).toMatchObject({
      status: "online",
      lastCheckAt: NOW,
    });

    const text = getJobLogText(db, job.id);
    expect(text).toContain("bad.service");
    expect(text).toContain("COMMAND_FAILED");
  });

  it("checks only the requested service for a single-service job", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const first = await createEnabledService(db, server.id, "first.service");
    await createEnabledService(db, server.id, "second.service");
    const job = createJob(db, {
      kind: "check",
      serverId: server.id,
      serviceId: first.id,
    });
    const log = createLog(db, job.id);
    const checked: string[] = [];

    const deps = makeDeps(db, {
      strategyFor: (service) => {
        checked.push(service.id);
        return strategyWith(async () => checkResult());
      },
    });

    await executeJob(deps, job, log);

    expect(checked).toEqual([first.id]);
    expect(getServiceRow(db, first.id)?.lastCheckedAt).toBe(NOW);
  });

  it("records lastCheckAt even when the connection fails", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "check", serverId: server.id });
    const log = createLog(db, job.id);

    const deps = makeDeps(db, {
      now: () => NOW,
      connect: async () => {
        throw new UpdaterError("SSH_CONNECT_FAILED", "no route to host");
      },
    });

    await expect(executeJob(deps, job, log)).rejects.toMatchObject({
      code: "SSH_CONNECT_FAILED",
    });
    expect(getServer(db, server.id)).toMatchObject({
      status: "offline",
      lastError: "no route to host",
      lastCheckAt: NOW,
    });
  });

  it("succeeds with no enabled services and still records the check time", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "check", serverId: server.id });
    const log = createLog(db, job.id);

    await executeJob(makeDeps(db), job, log);

    expect(getServer(db, server.id)?.lastCheckAt).toBe(NOW);
  });
});

describe("executeJob apt dispatch", () => {
  it("runs apt_check jobs and records the apt check time", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apt_check", serverId: server.id });
    const log = createLog(db, job.id);

    await executeJob(makeDeps(db), job, log);

    expect(getServer(db, server.id)).toMatchObject({
      lastAptCheckAt: NOW,
      packagesCheckedAt: NOW,
    });
  });

  it("runs apt_apply jobs through the apply and recheck path", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apt_apply", serverId: server.id });
    const log = createLog(db, job.id);

    await expect(executeJob(makeDeps(db), job, log)).resolves.toBeUndefined();

    expect(getServer(db, server.id)).toMatchObject({
      lastAptCheckAt: NOW,
      packagesCheckedAt: NOW,
    });
  });
});
