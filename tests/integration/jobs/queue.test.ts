import { describe, expect, it } from "vitest";

import { createJob, finishJob, getJob } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { upsertDiscoveredService } from "@/lib/db/repositories/services";
import {
  cancelQueuedJob,
  claimNextJob,
  countRunningJobs,
  hasActiveJobForServer,
  hasActiveJobForService,
  recoverRunningJobs,
} from "@/lib/jobs/queue";

import { createTestDb } from "../../helpers/db";

function createTestServer(db: ReturnType<typeof createTestDb>, index: number) {
  return createServer(db, {
    name: `server-${index}`,
    host: `198.51.100.${index + 1}`,
    username: "root",
    keyFile: "id_ed25519",
  });
}

function createTestService(db: ReturnType<typeof createTestDb>, serverId: string) {
  return upsertDiscoveredService(
    db,
    serverId,
    {
      type: "systemd",
      name: "demo",
      identifier: "demo.service",
      path: null,
      config: { unit: "demo.service", repoPath: null, updateCommand: null },
    },
    1000,
  ).service;
}

describe("job queue", () => {
  it("claims queued jobs by creation order, skipping busy and active servers", () => {
    const db = createTestDb();
    const s1 = createTestServer(db, 0);
    const s2 = createTestServer(db, 1);

    const a = createJob(db, { kind: "check", serverId: s1.id, createdBy: "user" });
    const b = createJob(db, { kind: "check", serverId: s1.id, createdBy: "user" });
    const c = createJob(db, { kind: "check", serverId: s2.id, createdBy: "user" });

    const first = claimNextJob(db, { activeServers: new Set(), now: 1 });
    expect(first?.id).toBe(a.id);
    expect(first?.status).toBe("running");
    expect(first?.startedAt).toBe(1);

    const second = claimNextJob(db, { activeServers: new Set([s1.id]), now: 2 });
    expect(second?.id).toBe(c.id);
    expect(second?.startedAt).toBe(2);

    finishJob(db, a.id, { status: "succeeded", finishedAt: 3 });
    expect(getJob(db, a.id)?.status).toBe("succeeded");
    expect(getJob(db, a.id)?.finishedAt).toBe(3);

    expect(recoverRunningJobs(db, 4)).toBe(1);
    expect(getJob(db, c.id)?.status).toBe("interrupted");
    expect(getJob(db, c.id)?.finishedAt).toBe(4);

    expect(getJob(db, b.id)?.status).toBe("queued");
  });

  it("skips servers that already have a running job even without activeServers", () => {
    const db = createTestDb();
    const s1 = createTestServer(db, 0);
    const s2 = createTestServer(db, 1);

    const a = createJob(db, { kind: "check", serverId: s1.id });
    const b = createJob(db, { kind: "check", serverId: s1.id });
    const c = createJob(db, { kind: "check", serverId: s2.id });

    expect(claimNextJob(db, { activeServers: new Set(), now: 1 })?.id).toBe(a.id);
    expect(claimNextJob(db, { activeServers: new Set(), now: 2 })?.id).toBe(c.id);
    expect(claimNextJob(db, { activeServers: new Set(), now: 3 })).toBeNull();
    expect(getJob(db, b.id)?.status).toBe("queued");
  });

  it("does not claim a job for a server marked active by the worker", () => {
    const db = createTestDb();
    const server = createTestServer(db, 0);

    createJob(db, { kind: "scan", serverId: server.id });
    expect(claimNextJob(db, { activeServers: new Set([server.id]), now: 1 })).toBeNull();
  });

  it("returns null when the queue is empty and ignores finished jobs", () => {
    const db = createTestDb();
    const server = createTestServer(db, 0);

    expect(claimNextJob(db, { activeServers: new Set(), now: 1 })).toBeNull();

    const job = createJob(db, { kind: "scan", serverId: server.id });
    finishJob(db, job.id, { status: "failed", errorCode: "COMMAND_FAILED", finishedAt: 2 });

    expect(claimNextJob(db, { activeServers: new Set(), now: 3 })).toBeNull();
  });

  it("recovers only running jobs", () => {
    const db = createTestDb();
    const s1 = createTestServer(db, 0);
    const s2 = createTestServer(db, 1);
    const s3 = createTestServer(db, 2);

    const running = createJob(db, { kind: "scan", serverId: s1.id });
    const queued = createJob(db, { kind: "scan", serverId: s2.id });
    const finished = createJob(db, { kind: "scan", serverId: s3.id });

    expect(claimNextJob(db, { activeServers: new Set(), now: 1 })?.id).toBe(running.id);
    finishJob(db, finished.id, { status: "succeeded", finishedAt: 2 });

    expect(recoverRunningJobs(db, 3)).toBe(1);
    expect(getJob(db, running.id)?.status).toBe("interrupted");
    expect(getJob(db, running.id)?.finishedAt).toBe(3);
    expect(getJob(db, queued.id)?.status).toBe("queued");
    expect(getJob(db, finished.id)?.status).toBe("succeeded");
    expect(recoverRunningJobs(db, 4)).toBe(0);
  });

  it("reports active jobs per server and per service", () => {
    const db = createTestDb();
    const server = createTestServer(db, 0);
    const otherServer = createTestServer(db, 1);
    const service = createTestService(db, server.id);

    expect(hasActiveJobForServer(db, server.id)).toBe(false);
    expect(hasActiveJobForService(db, service.id)).toBe(false);

    const job = createJob(db, { kind: "apply", serverId: server.id, serviceId: service.id });

    expect(hasActiveJobForServer(db, server.id)).toBe(true);
    expect(hasActiveJobForServer(db, otherServer.id)).toBe(false);
    expect(hasActiveJobForService(db, service.id)).toBe(true);
    expect(hasActiveJobForService(db, "missing-service")).toBe(false);

    finishJob(db, job.id, { status: "succeeded", finishedAt: 1 });
    expect(hasActiveJobForServer(db, server.id)).toBe(false);
    expect(hasActiveJobForService(db, service.id)).toBe(false);
  });

  it("cancels queued jobs but not running or finished jobs", () => {
    const db = createTestDb();
    const queuedServer = createTestServer(db, 0);
    const runningServer = createTestServer(db, 1);

    const queued = createJob(db, { kind: "check", serverId: queuedServer.id });
    const running = createJob(db, { kind: "check", serverId: runningServer.id });

    expect(claimNextJob(db, { activeServers: new Set(), now: 10 })?.id).toBe(queued.id);
    // `running` is still queued behind the busy server; claim it by finishing the first.
    finishJob(db, queued.id, { status: "succeeded", finishedAt: 11 });
    expect(claimNextJob(db, { activeServers: new Set(), now: 12 })?.id).toBe(running.id);

    expect(cancelQueuedJob(db, running.id, 13)).toBe(false);
    expect(getJob(db, running.id)?.status).toBe("running");

    const cancellable = createJob(db, { kind: "check", serverId: queuedServer.id });
    expect(cancelQueuedJob(db, cancellable.id, 14)).toBe(true);
    expect(getJob(db, cancellable.id)).toMatchObject({
      status: "cancelled",
      finishedAt: 14,
    });
    expect(cancelQueuedJob(db, cancellable.id, 15)).toBe(false);
  });

  it("counts running jobs", () => {
    const db = createTestDb();
    const s1 = createTestServer(db, 0);
    const s2 = createTestServer(db, 1);

    expect(countRunningJobs(db)).toBe(0);
    createJob(db, { kind: "scan", serverId: s1.id });
    createJob(db, { kind: "scan", serverId: s2.id });
    expect(countRunningJobs(db)).toBe(0);

    claimNextJob(db, { activeServers: new Set(), now: 1 });
    expect(countRunningJobs(db)).toBe(1);
    claimNextJob(db, { activeServers: new Set(), now: 2 });
    expect(countRunningJobs(db)).toBe(2);
  });
});
