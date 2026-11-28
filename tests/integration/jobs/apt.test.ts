import { describe, expect, it, vi } from "vitest";

import type { AptApplyResult, AptCheckResult } from "@/lib/apt";
import { createJob } from "@/lib/db/repositories/jobs";
import { getJobLogText } from "@/lib/db/repositories/logs";
import {
  listPackageUpdates,
  replacePackageUpdates,
  updatePackageCheckTimes,
} from "@/lib/db/repositories/packages";
import { createServer, getServer } from "@/lib/db/repositories/servers";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import { UpdaterError } from "@/lib/errors";
import { executeJob, type JobDeps } from "@/lib/jobs/execute";
import { JobLogWriter } from "@/lib/jobs/log-writer";
import type { LogSink } from "@/lib/ssh/types";

import { createTestDb } from "../../helpers/db";
import { FakeExecutor } from "../../helpers/fake-executor";

const NOW = 12_000;

const UPGRADE_COMMAND =
  "sudo -n env DEBIAN_FRONTEND=noninteractive LC_ALL=C apt-get -y " +
  "-o Dpkg::Options::=--force-confdef " +
  "-o Dpkg::Options::=--force-confold upgrade";

const SIMULATION = [
  "Inst curl [8.5.0] (8.6.0 Debian:12.5/stable-security [amd64])",
  "Inst vim [2.0] (2.1 Debian:12.5/stable [amd64])",
].join("\n");

function createTestServer(db: ReturnType<typeof createTestDb>) {
  return createServer(db, {
    name: "vps-1",
    host: "192.0.2.10",
    username: "deploy",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:abc",
  });
}

interface TestDepsOptions {
  connect?: JobDeps["connect"];
  checkApt?: JobDeps["checkApt"];
  applyApt?: JobDeps["applyApt"];
}

function makeDeps(db: ReturnType<typeof createTestDb>, options: TestDepsOptions = {}): JobDeps {
  return {
    db,
    connect: options.connect ?? (async () => ({ executor: new FakeExecutor() })),
    scanServer: async () => {
      throw new Error("scanServer should not be called");
    },
    strategyFor: () => {
      throw new Error("strategyFor should not be called");
    },
    ...(options.checkApt === undefined ? {} : { checkApt: options.checkApt }),
    ...(options.applyApt === undefined ? {} : { applyApt: options.applyApt }),
    settings: DEFAULT_SETTINGS,
    now: () => NOW,
  };
}

function createLog(db: ReturnType<typeof createTestDb>, jobId: string): LogSink {
  return new JobLogWriter(db, jobId, null);
}

function checkExecutor(
  simulation = `${SIMULATION}\n`,
  rebootCode = 0,
  updateResult: { stderr?: string; code?: number } = {},
): FakeExecutor {
  return new FakeExecutor([
    [/sudo -n true/, { code: 0 }],
    [/apt-get update/, { stdout: "", code: 0, ...updateResult }],
    [/apt-get -s upgrade/, { stdout: simulation, code: 0 }],
    [/reboot-required/, { code: rebootCode }],
  ]);
}

describe("executeJob apt_check", () => {
  it("persists packages, timestamps, and rebootRequired with the 3600 s budget", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apt_check", serverId: server.id });
    const log = createLog(db, job.id);
    const executor = checkExecutor();
    const deps = makeDeps(db, { connect: async () => ({ executor }) });

    await executeJob(deps, job, log);

    expect(getServer(db, server.id)).toMatchObject({
      packagesCheckedAt: NOW,
      lastAptCheckAt: NOW,
      rebootRequired: true,
    });

    expect(listPackageUpdates(db, server.id)).toMatchObject([
      {
        package: "curl",
        currentVersion: "8.5.0",
        newVersion: "8.6.0",
        isSecurity: true,
        checkedAt: NOW,
      },
      {
        package: "vim",
        currentVersion: "2.0",
        newVersion: "2.1",
        isSecurity: false,
        checkedAt: NOW,
      },
    ]);

    expect(executor.commands).toEqual([
      "sudo -n true",
      "sudo -n env LC_ALL=C apt-get update",
      "sudo -n env LC_ALL=C apt-get -s upgrade",
      "test -f /var/run/reboot-required",
    ]);
    for (const call of executor.calls) {
      expect(call.options?.timeoutMs).toBe(3_600_000);
    }

    const text = getJobLogText(db, job.id);
    expect(text).toContain("Checking APT updates");
    expect(text).toContain("2 update");
  });

  it("replaces a previous package snapshot with an empty one when no updates remain", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    replacePackageUpdates(
      db,
      server.id,
      [{ package: "nginx", currentVersion: "1.24.0", newVersion: "1.26.0" }],
      5_000,
    );
    updatePackageCheckTimes(db, server.id, { packagesCheckedAt: 5_000 });

    const job = createJob(db, { kind: "apt_check", serverId: server.id });
    const log = createLog(db, job.id);
    const executor = checkExecutor("", 1);
    const deps = makeDeps(db, { connect: async () => ({ executor }) });

    await executeJob(deps, job, log);

    expect(listPackageUpdates(db, server.id)).toEqual([]);
    expect(getServer(db, server.id)).toMatchObject({
      packagesCheckedAt: NOW,
      lastAptCheckAt: NOW,
      rebootRequired: false,
    });
  });

  it("preserves the prior snapshot and packagesCheckedAt when the check fails", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    replacePackageUpdates(
      db,
      server.id,
      [
        {
          package: "nginx",
          currentVersion: "1.24.0",
          newVersion: "1.26.0",
          isSecurity: true,
        },
      ],
      5_000,
    );
    updatePackageCheckTimes(db, server.id, { packagesCheckedAt: 5_000 });

    const job = createJob(db, { kind: "apt_check", serverId: server.id });
    const log = createLog(db, job.id);
    const executor = checkExecutor(undefined, 1, {
      stderr: "E: Could not get lock /var/lib/dpkg/lock-frontend",
      code: 100,
    });
    const deps = makeDeps(db, { connect: async () => ({ executor }) });

    await expect(executeJob(deps, job, log)).rejects.toMatchObject({ code: "APT_LOCKED" });

    expect(listPackageUpdates(db, server.id)).toMatchObject([
      {
        package: "nginx",
        currentVersion: "1.24.0",
        newVersion: "1.26.0",
        isSecurity: true,
        checkedAt: 5_000,
      },
    ]);
    expect(getServer(db, server.id)).toMatchObject({
      packagesCheckedAt: 5_000,
      lastAptCheckAt: NOW,
    });
  });

  it("fails on a locked apt but still stamps lastAptCheckAt", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apt_check", serverId: server.id });
    const log = createLog(db, job.id);
    const executor = checkExecutor(undefined, 1, {
      stderr: "E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 42",
      code: 100,
    });
    const deps = makeDeps(db, { connect: async () => ({ executor }) });

    await expect(executeJob(deps, job, log)).rejects.toMatchObject({ code: "APT_LOCKED" });

    expect(getServer(db, server.id)).toMatchObject({
      packagesCheckedAt: null,
      lastAptCheckAt: NOW,
      rebootRequired: false,
    });
    expect(listPackageUpdates(db, server.id)).toEqual([]);
    expect(getJobLogText(db, job.id)).toContain("APT check failed");
    expect(getJobLogText(db, job.id)).toContain("APT_LOCKED");
  });

  it("fails with SUDO_REQUIRED when passwordless sudo is missing", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apt_check", serverId: server.id });
    const log = createLog(db, job.id);
    const executor = new FakeExecutor([
      [/sudo -n true/, { stderr: "sudo: a password is required", code: 1 }],
    ]);
    const deps = makeDeps(db, { connect: async () => ({ executor }) });

    await expect(executeJob(deps, job, log)).rejects.toMatchObject({ code: "SUDO_REQUIRED" });

    expect(getServer(db, server.id)?.lastAptCheckAt).toBe(NOW);
    expect(getServer(db, server.id)?.packagesCheckedAt).toBeNull();
  });

  it("uses injected checkApt deps for the job handler", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apt_check", serverId: server.id });
    const log = createLog(db, job.id);
    const injected = vi.fn(async (): Promise<AptCheckResult> => ({
      packages: [
        { package: "openssl", currentVersion: null, newVersion: "3.0.1", isSecurity: true },
      ],
      rebootRequired: false,
    }));
    const deps = makeDeps(db, { checkApt: injected });

    await executeJob(deps, job, log);

    expect(injected).toHaveBeenCalledTimes(1);
    expect(listPackageUpdates(db, server.id)).toMatchObject([
      {
        package: "openssl",
        currentVersion: "",
        newVersion: "3.0.1",
        isSecurity: true,
      },
    ]);
    expect(getServer(db, server.id)).toMatchObject({
      packagesCheckedAt: NOW,
      lastAptCheckAt: NOW,
      rebootRequired: false,
    });
  });

  it("propagates a timeout, closes the executor, and still stamps lastAptCheckAt", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apt_check", serverId: server.id });
    const log = createLog(db, job.id);
    const executor = new FakeExecutor();
    const close = vi.spyOn(executor, "close");
    const controller = new AbortController();
    controller.abort(new UpdaterError("COMMAND_TIMEOUT", "apt check timed out"));
    const deps = makeDeps(db, { connect: async () => ({ executor }) });

    await expect(executeJob(deps, job, log, { signal: controller.signal })).rejects.toMatchObject({
      code: "COMMAND_TIMEOUT",
    });

    expect(close).toHaveBeenCalledTimes(1);
    expect(getServer(db, server.id)?.lastAptCheckAt).toBe(NOW);
    expect(getServer(db, server.id)?.packagesCheckedAt).toBeNull();
  });
});

describe("executeJob apt_apply", () => {
  function applyExecutor(
    options: {
      upgrade?: { stdout?: string; stderr?: string; code?: number };
      update?: { stdout?: string; stderr?: string; code?: number };
      simulation?: string;
      rebootCode?: number;
    } = {},
  ): FakeExecutor {
    return new FakeExecutor([
      [/sudo -n true/, { code: 0 }],
      [/apt-get -y/, { stdout: "Setting up curl...\n", code: 0, ...options.upgrade }],
      [/apt-get update/, { code: 0, ...options.update }],
      [/apt-get -s upgrade/, { stdout: options.simulation ?? `${SIMULATION}\n`, code: 0 }],
      [/reboot-required/, { code: options.rebootCode ?? 1 }],
    ]);
  }

  it("applies the exact upgrade and then rechecks within the 3600 s apt budget", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apt_apply", serverId: server.id });
    const log = createLog(db, job.id);
    const executor = applyExecutor();
    const deps = makeDeps(db, { connect: async () => ({ executor }) });

    await executeJob(deps, job, log);

    const upgradeIndex = executor.commands.indexOf(UPGRADE_COMMAND);
    const updateIndex = executor.commands.indexOf("sudo -n env LC_ALL=C apt-get update");
    const simulateIndex = executor.commands.indexOf("sudo -n env LC_ALL=C apt-get -s upgrade");

    expect(upgradeIndex).toBeGreaterThan(-1);
    expect(updateIndex).toBeGreaterThan(upgradeIndex);
    expect(simulateIndex).toBeGreaterThan(updateIndex);

    const upgradeCall = executor.calls[upgradeIndex];
    expect(upgradeCall?.options?.timeoutMs).toBe(3_600_000);
    expect(executor.calls[updateIndex]?.options?.timeoutMs).toBe(3_600_000);
    expect(executor.calls[simulateIndex]?.options?.timeoutMs).toBe(3_600_000);

    expect(listPackageUpdates(db, server.id)).toHaveLength(2);
    expect(getServer(db, server.id)).toMatchObject({
      packagesCheckedAt: NOW,
      lastAptCheckAt: NOW,
      rebootRequired: false,
    });

    const text = getJobLogText(db, job.id);
    expect(text).toContain("Applying APT updates");
    expect(text).toContain(`$ ${UPGRADE_COMMAND}`);
    expect(text).toContain("Post-apply APT check");
  });

  it("fails the job and does not recheck when the upgrade fails", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apt_apply", serverId: server.id });
    const log = createLog(db, job.id);
    const executor = applyExecutor({
      upgrade: { stderr: "E: Could not get lock /var/lib/dpkg/lock", code: 100 },
    });
    const deps = makeDeps(db, { connect: async () => ({ executor }) });

    await expect(executeJob(deps, job, log)).rejects.toMatchObject({ code: "APT_LOCKED" });

    expect(executor.commands).not.toContain("sudo -n env LC_ALL=C apt-get update");
    expect(listPackageUpdates(db, server.id)).toEqual([]);
    expect(getServer(db, server.id)).toMatchObject({
      packagesCheckedAt: null,
      lastAptCheckAt: null,
    });
  });

  it("keeps a successful apply successful when the post-apply check fails", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apt_apply", serverId: server.id });
    const log = createLog(db, job.id);
    const executor = applyExecutor({
      update: { stderr: "E: Could not get lock /var/lib/dpkg/lock", code: 100 },
    });
    const deps = makeDeps(db, { connect: async () => ({ executor }) });

    await expect(executeJob(deps, job, log)).resolves.toBeUndefined();

    expect(listPackageUpdates(db, server.id)).toEqual([]);
    const text = getJobLogText(db, job.id);
    expect(text).toContain("Post-apply APT check failed");
    expect(text).toContain("APT_LOCKED");
  });

  it("uses injected applyApt and checkApt deps", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apt_apply", serverId: server.id });
    const log = createLog(db, job.id);
    const apply = vi.fn(async (): Promise<AptApplyResult> => ({ success: true }));
    const check = vi.fn(async (): Promise<AptCheckResult> => ({
      packages: [],
      rebootRequired: true,
    }));
    const deps = makeDeps(db, { applyApt: apply, checkApt: check });

    await executeJob(deps, job, log);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledTimes(1);
    expect(getServer(db, server.id)).toMatchObject({
      packagesCheckedAt: NOW,
      lastAptCheckAt: NOW,
      rebootRequired: true,
    });
  });

  it("propagates cancellation during apply", async () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const job = createJob(db, { kind: "apt_apply", serverId: server.id });
    const log = createLog(db, job.id);
    const executor = applyExecutor();
    const close = vi.spyOn(executor, "close");
    const controller = new AbortController();
    controller.abort(new UpdaterError("COMMAND_TIMEOUT", "apt apply timed out"));
    const deps = makeDeps(db, { connect: async () => ({ executor }) });

    await expect(executeJob(deps, job, log, { signal: controller.signal })).rejects.toMatchObject({
      code: "COMMAND_TIMEOUT",
    });

    expect(close).toHaveBeenCalledTimes(1);
    expect(listPackageUpdates(db, server.id)).toEqual([]);
  });
});
