import fs from "node:fs";
import path from "node:path";
import Sqlite from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { SEEDED } from "./runtime";

export interface SeedFingerprints {
  stable: string;
  rotating: string;
  keyFile: string;
}

type ServiceType = "compose" | "git" | "systemd" | "container";
type ServiceState = "discovered" | "enabled" | "disabled" | "ignored" | "missing";
type ServiceStatus = "ok" | "update_available" | "unknown" | "error";

interface ServerSeed {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  fingerprint: string | null;
  status: "online" | "offline" | "unknown";
  tags: string[];
}

interface ServiceSeed {
  id: string;
  serverId: string;
  type: ServiceType;
  name: string;
  identifier: string;
  path: string | null;
  config: unknown;
  state: ServiceState;
  previousState?: ServiceState | null;
  status: ServiceStatus;
  currentVersion?: string | null;
  availableVersion?: string | null;
  updateAvailable?: boolean;
  lastCheckedAt?: number | null;
  lastError?: string | null;
}

const BASE_TIME = Date.UTC(2026, 11, 1, 9, 0, 0);

export function seedDatabase(
  databasePath: string,
  migrationsDir: string,
  keys: SeedFingerprints,
): void {
  const client = new Sqlite(databasePath);
  client.pragma("journal_mode = WAL");
  client.pragma("foreign_keys = ON");
  client.pragma("busy_timeout = 5000");

  const db = drizzle(client);
  migrate(db, { migrationsFolder: migrationsDir });

  const insertServer = client.prepare(`
    insert into servers (
      id, name, host, port, username, keyFile, hostKeyFingerprint, tags, osName, osVersion,
      dockerVersion, composeVersion, systemdAvailable, aptAvailable, status, lastSeenAt,
      lastError, packagesCheckedAt, rebootRequired, lastCheckAt, lastAptCheckAt,
      lastSuccessfulCheckAt, createdAt, updatedAt
    ) values (
      @id, @name, @host, @port, @username, @keyFile, @hostKeyFingerprint, @tags, @osName, @osVersion,
      @dockerVersion, @composeVersion, @systemdAvailable, @aptAvailable, @status, @lastSeenAt,
      @lastError, @packagesCheckedAt, @rebootRequired, @lastCheckAt, @lastAptCheckAt,
      @lastSuccessfulCheckAt, @createdAt, @updatedAt
    )
  `);
  const insertService = client.prepare(`
    insert into services (
      id, serverId, type, name, identifier, path, config, state, previousState, status,
      currentVersion, availableVersion, updateAvailable, lastCheckedAt, lastAppliedAt,
      lastError, createdAt, updatedAt
    ) values (
      @id, @serverId, @type, @name, @identifier, @path, @config, @state, @previousState, @status,
      @currentVersion, @availableVersion, @updateAvailable, @lastCheckedAt, @lastAppliedAt,
      @lastError, @createdAt, @updatedAt
    )
  `);
  const insertCheck = client.prepare(`
    insert into service_checks (id, serviceId, checkedAt, status, currentVersion, availableVersion, details)
    values (@id, @serviceId, @checkedAt, @status, @currentVersion, @availableVersion, @details)
  `);
  const insertJob = client.prepare(`
    insert into jobs (
      id, kind, serverId, serviceId, batchId, status, createdAt, startedAt, finishedAt,
      exitCode, errorCode, errorMessage, logBytes, createdBy, cancelRequestedAt, payload, result
    ) values (
      @id, @kind, @serverId, @serviceId, @batchId, @status, @createdAt, @startedAt, @finishedAt,
      @exitCode, @errorCode, @errorMessage, @logBytes, @createdBy, @cancelRequestedAt, @payload, @result
    )
  `);
  const insertLog = client.prepare(`
    insert into job_logs (jobId, seq, stream, chunk, createdAt)
    values (@jobId, @seq, @stream, @chunk, @createdAt)
  `);
  const insertSetting = client.prepare(`
    insert into settings (key, value, updatedAt) values (@key, @value, @updatedAt)
  `);

  const now = Date.now();
  const servers: ServerSeed[] = [];

  for (let index = 1; index <= 18; index += 1) {
    const suffix = String(index).padStart(2, "0");
    servers.push({
      id: `srv-${suffix}`,
      name: `Server ${suffix}`,
      host: `10.10.0.${index}`,
      port: 22,
      username: "deploy",
      fingerprint: fakeFingerprint(index),
      status: index % 5 === 0 ? "offline" : index % 7 === 0 ? "unknown" : "online",
      tags: index % 3 === 0 ? ["prod", "web"] : index % 3 === 1 ? ["staging"] : ["prod", "db"],
    });
  }

  servers.push({
    id: SEEDED.liveServerId,
    name: "Live Host",
    host: "127.0.0.1",
    port: 2301,
    username: "deploy",
    fingerprint: keys.stable,
    status: "online",
    tags: ["prod", "live"],
  });
  servers.push({
    id: SEEDED.rotatingServerId,
    name: "Rotation Host",
    host: "127.0.0.1",
    port: 2302,
    username: "deploy",
    fingerprint: keys.rotating,
    status: "online",
    tags: ["prod", "rotate"],
  });

  for (const server of servers) {
    const { fingerprint, tags, ...rest } = server;
    insertServer.run({
      ...rest,
      hostKeyFingerprint: fingerprint,
      keyFile: keys.keyFile,
      tags: JSON.stringify(tags),
      osName: "Ubuntu",
      osVersion: "24.04",
      dockerVersion: server.id === SEEDED.liveServerId ? "27.0.3" : null,
      composeVersion: server.id === SEEDED.liveServerId ? "2.29.1" : null,
      systemdAvailable: 1,
      aptAvailable: 1,
      lastSeenAt: server.status === "offline" ? BASE_TIME - 3_600_000 : now - 60_000,
      lastError: server.status === "offline" ? "SSH_CONNECT_FAILED" : null,
      // Equal attempt/success timestamps keep the scheduler from enqueueing
      // background checks during a short E2E run.
      packagesCheckedAt: now - 600_000,
      rebootRequired: 0,
      lastCheckAt: now - 600_000,
      lastAptCheckAt: now - 600_000,
      lastSuccessfulCheckAt: now - 600_000,
      createdAt: BASE_TIME,
      updatedAt: now - 60_000,
    });
  }

  const services: ServiceSeed[] = [];
  const statuses: ServiceStatus[] = ["ok", "update_available", "unknown", "error"];
  const states: ServiceState[] = ["enabled", "disabled", "discovered"];

  for (let index = 1; index <= 18; index += 1) {
    const suffix = String(index).padStart(2, "0");
    const serverId = `srv-${suffix}`;
    services.push({
      id: `svc-${suffix}-git`,
      serverId,
      type: "git",
      name: `app-${suffix}`,
      identifier: `/srv/${suffix}/app`,
      path: `/srv/${suffix}/app`,
      config: gitConfig(`/srv/${suffix}/app`, "npm ci && npm run build", `app-${suffix}.service`),
      state: states[index % states.length] ?? "discovered",
      status: statuses[index % statuses.length] ?? "unknown",
      currentVersion: "abc1234",
      availableVersion: "def5678",
      updateAvailable: statuses[index % statuses.length] === "update_available",
      lastCheckedAt: now - 600_000,
    });
    services.push({
      id: `svc-${suffix}-systemd`,
      serverId,
      type: "systemd",
      name: `unit-${suffix}.service`,
      identifier: `unit-${suffix}.service`,
      path: `/srv/${suffix}/unit`,
      config: {
        unit: `unit-${suffix}.service`,
        repoPath: null,
        updateCommand: null,
      },
      state: "enabled",
      status: index % 2 === 0 ? "ok" : "unknown",
      currentVersion: "Mon 2026-11-30 10:00:00 UTC",
      lastCheckedAt: now - 600_000,
    });
    services.push({
      id: `svc-${suffix}-container`,
      serverId,
      type: "container",
      name: `container-${suffix}`,
      identifier: `container-${suffix}`,
      path: null,
      config: { containerName: `container-${suffix}`, image: `nginx:${index}` },
      state: "discovered",
      status: index % 4 === 0 ? "update_available" : "unknown",
      currentVersion: "sha256:local",
      availableVersion: index % 4 === 0 ? "sha256:remote" : null,
      updateAvailable: index % 4 === 0,
      lastCheckedAt: now - 600_000,
    });
  }

  services.push(
    {
      id: SEEDED.services.git,
      serverId: SEEDED.liveServerId,
      type: "git",
      name: "live-app",
      identifier: "/srv/live-app",
      path: "/srv/live-app",
      config: gitConfig("/srv/live-app", "npm ci && npm run build", "demo-app.service"),
      state: "enabled",
      status: "update_available",
      currentVersion: "abc1234",
      availableVersion: "def5678",
      updateAvailable: true,
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.badBuild,
      serverId: SEEDED.liveServerId,
      type: "git",
      name: "bad-build-app",
      identifier: "/srv/badbuild",
      path: "/srv/badbuild",
      config: gitConfig("/srv/badbuild", "npm run build", "demo-app.service"),
      state: "enabled",
      status: "update_available",
      currentVersion: "abc1234",
      availableVersion: "def5678",
      updateAvailable: true,
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.slowApply,
      serverId: SEEDED.liveServerId,
      type: "git",
      name: "slow-apply-app",
      identifier: "/srv/slow-apply",
      path: "/srv/slow-apply",
      config: gitConfig("/srv/slow-apply", "npm run build", "demo-app.service"),
      state: "enabled",
      status: "update_available",
      currentVersion: "abc1234",
      availableVersion: "def5678",
      updateAvailable: true,
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.systemd,
      serverId: SEEDED.liveServerId,
      type: "systemd",
      name: "uptime-agent.service",
      identifier: "uptime-agent.service",
      path: "/opt/uptime-agent",
      config: {
        unit: "uptime-agent.service",
        repoPath: null,
        updateCommand: "/usr/local/bin/update-agent",
      },
      state: "enabled",
      status: "unknown",
      currentVersion: "Mon 2026-11-30 10:00:00 UTC",
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.container,
      serverId: SEEDED.liveServerId,
      type: "container",
      name: "standalone",
      identifier: "standalone",
      path: null,
      config: { containerName: "standalone", image: "nginx:1" },
      state: "discovered",
      status: "unknown",
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.missing,
      serverId: SEEDED.liveServerId,
      type: "systemd",
      name: "gone.service",
      identifier: "gone.service",
      path: "/opt/gone",
      config: { unit: "gone.service", repoPath: null, updateCommand: null },
      state: "missing",
      previousState: "enabled",
      status: "unknown",
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.disabled,
      serverId: SEEDED.liveServerId,
      type: "git",
      name: "disabled-app",
      identifier: "/srv/disabled",
      path: "/srv/disabled",
      config: gitConfig("/srv/disabled", "npm run build", "demo-app.service"),
      state: "disabled",
      status: "ok",
      currentVersion: "abc1234",
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.ignored,
      serverId: SEEDED.liveServerId,
      type: "systemd",
      name: "ignored.service",
      identifier: "ignored.service",
      path: "/opt/ignored",
      config: { unit: "ignored.service", repoPath: null, updateCommand: null },
      state: "ignored",
      status: "ok",
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.compose,
      serverId: SEEDED.liveServerId,
      type: "compose",
      name: "shop",
      identifier: "shop",
      path: "/srv/shop",
      config: {
        projectName: "shop",
        configFiles: ["/srv/shop/compose.yaml"],
        workdir: "/srv/shop",
        buildServices: [],
      },
      state: "enabled",
      status: "ok",
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.bulkGit,
      serverId: SEEDED.liveServerId,
      type: "git",
      name: "bulk-git",
      identifier: "/srv/bulk-git",
      path: "/srv/bulk-git",
      config: gitConfig("/srv/bulk-git", "npm run build", "bulk.service"),
      state: "enabled",
      status: "update_available",
      currentVersion: "abc1234",
      availableVersion: "def5678",
      updateAvailable: true,
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.bulkSystemd,
      serverId: SEEDED.liveServerId,
      type: "systemd",
      name: "bulk-systemd.service",
      identifier: "bulk-systemd.service",
      path: "/opt/bulk-systemd",
      config: {
        unit: "bulk-systemd.service",
        repoPath: null,
        updateCommand: "/usr/local/bin/update-agent",
      },
      state: "enabled",
      status: "unknown",
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.bulkContainer,
      serverId: SEEDED.liveServerId,
      type: "container",
      name: "bulk-container",
      identifier: "bulk-container",
      path: null,
      config: { containerName: "bulk-container", image: "nginx:2" },
      state: "discovered",
      status: "unknown",
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.bulkMissing,
      serverId: SEEDED.liveServerId,
      type: "systemd",
      name: "bulk-missing.service",
      identifier: "bulk-missing.service",
      path: "/opt/bulk-missing",
      config: { unit: "bulk-missing.service", repoPath: null, updateCommand: null },
      state: "missing",
      previousState: "enabled",
      status: "unknown",
      lastCheckedAt: now - 120_000,
    },
    {
      id: SEEDED.services.bulkDisabled,
      serverId: SEEDED.liveServerId,
      type: "git",
      name: "bulk-disabled",
      identifier: "/srv/bulk-disabled",
      path: "/srv/bulk-disabled",
      config: gitConfig("/srv/bulk-disabled", "npm run build", "bulk.service"),
      state: "disabled",
      status: "ok",
      currentVersion: "abc1234",
      lastCheckedAt: now - 120_000,
    },
  );

  for (const service of services) {
    insertService.run({
      ...service,
      config: JSON.stringify(service.config),
      previousState: service.previousState ?? null,
      currentVersion: service.currentVersion ?? null,
      availableVersion: service.availableVersion ?? null,
      updateAvailable: service.updateAvailable === true ? 1 : 0,
      lastCheckedAt: service.lastCheckedAt ?? null,
      lastAppliedAt: null,
      lastError: service.lastError ?? null,
      createdAt: BASE_TIME,
      updatedAt: now - 120_000,
    });

    if (service.status === "ok" || service.status === "update_available") {
      insertCheck.run({
        id: `chk-${service.id}`,
        serviceId: service.id,
        checkedAt: now - 120_000,
        status: service.status,
        currentVersion: service.currentVersion ?? null,
        availableVersion: service.availableVersion ?? null,
        details: JSON.stringify({ seeded: true }),
      });
    }
  }

  const baseJob = {
    serviceId: null,
    batchId: null,
    startedAt: null,
    finishedAt: null,
    exitCode: 0,
    errorCode: null,
    errorMessage: null,
    logBytes: 0,
    createdBy: "user",
    cancelRequestedAt: null,
    payload: null,
  };

  // Seeded as running before the app process starts. Startup recovery must
  // convert it to interrupted and must not enqueue a replacement job.
  insertJob.run({
    ...baseJob,
    id: SEEDED.interruptedJobId,
    kind: "check",
    serverId: "srv-02",
    status: "running",
    createdAt: now - 300_000,
    startedAt: now - 290_000,
    result: null,
  });

  const terminalStatuses: Array<{
    id: string;
    status: string;
    kind: string;
    errorCode: string | null;
    batchId: string | null;
    result: string | null;
  }> = [
    {
      id: "job-seed-succeeded",
      status: "succeeded",
      kind: "scan",
      errorCode: null,
      batchId: null,
      result: JSON.stringify({
        counts: { created: 3, updated: 0, missing: 0 },
        remoteChange: "none",
      }),
    },
    {
      id: "job-seed-failed",
      status: "failed",
      kind: "apply",
      errorCode: "BUILD_FAILED",
      batchId: null,
      result: JSON.stringify({ remoteChange: "confirmed", phase: "mutate" }),
    },
    {
      id: "job-seed-cancelled",
      status: "cancelled",
      kind: "check",
      errorCode: null,
      batchId: null,
      result: null,
    },
    {
      id: "job-batch-a",
      status: "succeeded",
      kind: "check",
      errorCode: null,
      batchId: SEEDED.batchId,
      result: JSON.stringify({ counts: { succeeded: 1 }, remoteChange: "none" }),
    },
    {
      id: "job-batch-b",
      status: "failed",
      kind: "check",
      errorCode: "COMMAND_FAILED",
      batchId: SEEDED.batchId,
      result: JSON.stringify({ counts: { failed: 1 }, remoteChange: "none" }),
    },
  ];

  for (const [index, job] of terminalStatuses.entries()) {
    insertJob.run({
      ...baseJob,
      id: job.id,
      kind: job.kind,
      serverId: index % 2 === 0 ? "srv-03" : "srv-04",
      status: job.status,
      createdAt: now - 240_000 + index * 1_000,
      startedAt: now - 239_000 + index * 1_000,
      finishedAt: now - 238_000 + index * 1_000,
      errorCode: job.errorCode,
      batchId: job.batchId,
      result: job.result,
    });
  }

  insertLog.run({
    jobId: "job-seed-succeeded",
    seq: 1,
    stream: "system",
    chunk: "Starting scan job job-seed-succeeded\n",
    createdAt: now - 239_000,
  });
  insertLog.run({
    jobId: "job-seed-succeeded",
    seq: 2,
    stream: "stdout",
    chunk: "Finished scan job job-seed-succeeded\n",
    createdAt: now - 238_000,
  });

  const settings: Record<string, unknown> = {
    locale: "ru",
    timezone: "UTC",
    scanRoots: ["/srv", "/opt"],
    scanMaxDepth: 4,
    globalConcurrency: 3,
    checkIntervalHours: 6,
    jobLogRetentionDays: 30,
    jobRetentionDays: 90,
    checkRetentionDays: 90,
    logMaxBytes: 10_485_760,
  };

  for (const [key, value] of Object.entries(settings)) {
    insertSetting.run({ key, value: JSON.stringify(value), updatedAt: now });
  }

  client.pragma("wal_checkpoint(TRUNCATE)");
  client.close();

  // The keys directory is intentionally created by global setup, not here.
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
}

function fakeFingerprint(index: number): string {
  const seed = Buffer.from(`seeded-server-${index}`).toString("base64").replace(/=+$/, "");

  return `SHA256:${seed.padEnd(43, "A").slice(0, 43)}`;
}

function gitConfig(repoPath: string, buildCommand: string, unit: string): Record<string, unknown> {
  return {
    repoPath,
    branch: "main",
    remote: "origin",
    buildCommand,
    restartCommand: `systemctl restart '${unit}'`,
    restartKind: "systemd",
    systemdUnit: unit,
    composeProject: null,
  };
}
