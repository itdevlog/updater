import { afterEach, describe, expect, it } from "vitest";
import { createTestDb } from "../../helpers/db";
import { FakeExecutor } from "../../helpers/fake-executor";
import type { FakeCommandRule } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";
import { buildAptPlan } from "@/lib/apt";
import type { Database } from "@/lib/db";
import {
  cancelQueuedJob,
  claimNextJob,
  enqueueJob,
  getJob,
  requestRunningCancellation,
} from "@/lib/db/repositories/jobs";
import { listPackageUpdates, replacePackageUpdates } from "@/lib/db/repositories/packages";
import { createServer, getServer, updateServer } from "@/lib/db/repositories/servers";
import { hashCommandPlan } from "@/lib/domain/command-plan";
import { parseJobResult } from "@/lib/domain/job";
import type { AptApplyJobPayloadInput } from "@/lib/domain/job";
import { UpdaterError } from "@/lib/errors";
import { executeJob, type JobDeps } from "@/lib/jobs/execute";

const NOW = 1_700_000_500_000;
const FINGERPRINT = "SHA256:" + "f".repeat(43);
const LOCK_MESSAGE =
  "E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 42 (apt-get)";

function successRules(
  overrides: {
    reboot?: FakeCommandRule;
    update?: FakeCommandRule;
    simulate?: FakeCommandRule;
  } = {},
): FakeCommandRule[] {
  return [
    [/sudo -n true/, { code: 0 }],
    overrides.update ?? [/apt-get update/, { code: 0 }],
    overrides.simulate ?? [
      /apt-get -s upgrade/,
      {
        stdout:
          "Inst curl [8.5.0] (8.6.0 Debian:12.5/stable-security [amd64])\n" +
          "Inst tzdata [2024a] (2024b Debian:12.5/stable [all])\n",
      },
    ],
    overrides.reboot ?? [/reboot-required/, { code: 1 }],
  ];
}

describe("apt jobs", () => {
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
      name: `apt-server-${hostCounter}`,
      host: `203.0.113.${150 + hostCounter}`,
      username: "deploy",
      keyFile: "id_ed25519",
      hostKeyFingerprint: fingerprint,
    });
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
      strategyFor: () => {
        throw new UpdaterError("NOT_IMPLEMENTED", "service strategies not used");
      },
      now: () => NOW,
      arch: "amd64",
      timeoutMs: 3_600_000,
      signal: new AbortController().signal,
      ...overrides,
      get connectCalls() {
        return connectCalls;
      },
    };

    return result;
  }

  function aptPayload(plan = buildAptPlan({ isRoot: false })): AptApplyJobPayloadInput {
    return {
      commandPlan: plan,
      commandPlanHash: hashCommandPlan(plan),
    };
  }

  function enqueueAptApply(database: Database, targetId: string, payload = aptPayload()) {
    return enqueueJob(database, {
      kind: "apt_apply",
      serverId: targetId,
      payload,
    }).job;
  }

  it("records the same completion timestamp for a slow successful apt check", async () => {
    const database = db();
    const target = server(database);
    const executor = new FakeExecutor({ commands: successRules() });
    const job = enqueueJob(database, { kind: "apt_check", serverId: target.id }).job;
    let clock = NOW;
    const advancingNow = () => {
      const value = clock;
      clock += 10_000;
      return value;
    };

    const result = await executeJob(
      deps(database, executor, { now: advancingNow }),
      job,
      new FakeLogSink(),
    );
    const stored = getServer(database, target.id);

    expect(stored?.packagesCheckedAt).not.toBeNull();
    expect(stored?.lastAptCheckAt).toBe(stored?.packagesCheckedAt);
    expect(result?.packagesCheckedAt).toBe(stored?.packagesCheckedAt);
  });

  it("runs apt_check, persists the complete snapshot, and records the attempt timestamp", async () => {
    const database = db();
    const target = server(database);
    const executor = new FakeExecutor({ commands: successRules() });
    const job = enqueueJob(database, { kind: "apt_check", serverId: target.id }).job;

    const result = await executeJob(deps(database, executor), job, new FakeLogSink());

    expect(result).toMatchObject({
      rebootRequired: false,
      counts: { total: 2, security: 1 },
    });
    expect(result?.packages).toHaveLength(2);
    expect(getServer(database, target.id)).toMatchObject({
      status: "online",
      packagesCheckedAt: NOW,
      rebootRequired: false,
      lastAptCheckAt: NOW,
    });
    expect(listPackageUpdates(database, target.id)).toMatchObject([
      { package: "curl", isSecurity: true, checkedAt: NOW },
      { package: "tzdata", isSecurity: false, checkedAt: NOW },
    ]);
    expect(executor.closed).toBe(true);
  });

  it("keeps the previous snapshot and reboot flag when apt_check fails", async () => {
    const database = db();
    const target = server(database);
    replacePackageUpdates(
      database,
      target.id,
      [{ package: "oldpkg", currentVersion: "1.0", newVersion: "1.1", isSecurity: false }],
      1_000,
    );
    updateServer(database, target.id, { packagesCheckedAt: 1_000, rebootRequired: true });
    const executor = new FakeExecutor({
      commands: successRules({ update: [/apt-get update/, { code: 100, stderr: LOCK_MESSAGE }] }),
    });
    const job = enqueueJob(database, { kind: "apt_check", serverId: target.id }).job;

    await expect(
      executeJob(deps(database, executor), job, new FakeLogSink()),
    ).rejects.toMatchObject({ code: "APT_LOCKED" });

    expect(listPackageUpdates(database, target.id)).toMatchObject([
      { package: "oldpkg", checkedAt: 1_000 },
    ]);
    expect(getServer(database, target.id)).toMatchObject({
      packagesCheckedAt: 1_000,
      rebootRequired: true,
      lastAptCheckAt: NOW,
    });
    expect(executor.closed).toBe(true);
  });

  it("fails an unconfirmed apt_check before SSH authentication or any command", async () => {
    const database = db();
    const target = server(database, null);
    const executor = new FakeExecutor();
    const dependencies = deps(database, executor);
    const job = enqueueJob(database, { kind: "apt_check", serverId: target.id }).job;

    await expect(executeJob(dependencies, job, new FakeLogSink())).rejects.toMatchObject({
      code: "HOST_KEY_UNCONFIRMED",
    });

    expect(dependencies.connectCalls).toBe(0);
    expect(executor.commands).toEqual([]);
    expect(executor.streamedCommands).toEqual([]);
  });

  it("applies the immutable plan once and persists a best-effort recheck", async () => {
    const database = db();
    const target = server(database);
    const plan = buildAptPlan({ isRoot: false });
    const job = enqueueAptApply(database, target.id, aptPayload(plan));
    const executor = new FakeExecutor({ commands: successRules() });

    const result = await executeJob(deps(database, executor), job, new FakeLogSink());

    expect(result).toMatchObject({
      remoteChange: "confirmed",
      recheck: { performed: true, ok: true },
    });
    expect(result?.errorCode).toBeUndefined();
    expect(
      executor.streamedCommands.filter((command) => command.includes("apt-get -y")),
    ).toHaveLength(1);
    expect(executor.streamedCommands).toEqual(
      expect.arrayContaining(plan.steps.map((step) => step.command)),
    );
    expect(getServer(database, target.id)).toMatchObject({
      packagesCheckedAt: NOW,
      rebootRequired: false,
    });
    expect(listPackageUpdates(database, target.id)).toMatchObject([
      { package: "curl", currentVersion: "8.5.0", newVersion: "8.6.0" },
      { package: "tzdata" },
    ]);
  });

  it("never masks a disconnected upgrade with a successful-looking recheck and never re-executes", async () => {
    const database = db();
    const target = server(database);
    const job = enqueueAptApply(database, target.id);
    const executor = new FakeExecutor({
      commands: [
        [/sudo -n true/, { code: 0 }],
        [/apt-get -y/, () => Promise.reject(new Error("connection lost during upgrade"))],
        [/apt-get update/, () => Promise.reject(new Error("connection still lost"))],
      ],
    });

    await expect(
      executeJob(deps(database, executor), job, new FakeLogSink()),
    ).rejects.toMatchObject({ code: "APT_FAILED" });

    const stored = getJob(database, job.id);
    expect(stored?.status).toBe("queued");
    expect(parseJobResult(stored?.result)).toMatchObject({
      phase: "mutate",
      remoteChange: "possible",
      errorCode: "APT_FAILED",
      recheck: { performed: true, ok: false },
    });
    expect(executor.commands.filter((command) => command.includes("apt-get -y"))).toHaveLength(1);
    expect(getServer(database, target.id)?.packagesCheckedAt).not.toBe(NOW);
  });

  it("maps an apt_apply lock failure without running a recheck after a known non-mutation", async () => {
    const database = db();
    const target = server(database);
    const job = enqueueAptApply(database, target.id);
    const executor = new FakeExecutor({
      commands: [
        [/sudo -n true/, { code: 0 }],
        [/apt-get -y/, { code: 100, stderr: LOCK_MESSAGE }],
      ],
    });

    await expect(
      executeJob(deps(database, executor), job, new FakeLogSink()),
    ).rejects.toMatchObject({ code: "APT_LOCKED" });

    const result = parseJobResult(getJob(database, job.id)?.result);
    expect(result).toMatchObject({
      phase: "mutate",
      remoteChange: "none",
      errorCode: "APT_LOCKED",
    });
    expect(result?.recheck).toBeUndefined();
    expect(executor.streamedCommands.some((command) => command.includes("apt-get update"))).toBe(
      false,
    );
  });

  it("rejects an inconsistent apt_apply hash before connecting", async () => {
    const database = db();
    const target = server(database);
    const job = enqueueAptApply(database, target.id, aptPayloadWithHash("0".repeat(64)));
    const executor = new FakeExecutor();
    const dependencies = deps(database, executor);

    await expect(executeJob(dependencies, job, new FakeLogSink())).rejects.toMatchObject({
      code: "PREVIEW_STALE",
    });

    expect(dependencies.connectCalls).toBe(0);
    expect(executor.commands).toEqual([]);
  });

  it("fails an unconfirmed apt_apply before SSH authentication or any command", async () => {
    const database = db();
    const target = server(database, null);
    const job = enqueueAptApply(database, target.id);
    const executor = new FakeExecutor();
    const dependencies = deps(database, executor);

    await expect(executeJob(dependencies, job, new FakeLogSink())).rejects.toMatchObject({
      code: "HOST_KEY_UNCONFIRMED",
    });

    expect(dependencies.connectCalls).toBe(0);
    expect(executor.commands).toEqual([]);
  });

  it("allows queued apt_apply cancellation but rejects running cancellation", () => {
    const database = db();
    const target = server(database);
    const queued = enqueueAptApply(database, target.id);

    expect(cancelQueuedJob(database, queued.id, NOW)).toBe(true);
    expect(getJob(database, queued.id)?.status).toBe("cancelled");

    const running = enqueueAptApply(database, target.id);
    expect(claimNextJob(database, { activeServers: new Set(), now: NOW })?.id).toBe(running.id);
    expect(() => requestRunningCancellation(database, running.id, NOW)).toThrow(
      expect.objectContaining({ code: "JOB_NOT_CANCELLABLE" }),
    );
    expect(getJob(database, running.id)?.status).toBe("running");
  });

  function aptPayloadWithHash(commandPlanHash: string): AptApplyJobPayloadInput {
    const plan = buildAptPlan({ isRoot: false });

    return { commandPlan: plan, commandPlanHash };
  }
});
