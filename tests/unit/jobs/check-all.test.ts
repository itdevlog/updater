import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db";
import { enqueueJob, listJobs } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { UpdaterError } from "@/lib/errors";
import type { CreateJobInput } from "@/lib/domain/job";
import type { EnqueueResult } from "@/lib/jobs/types";
import { runCheckAll } from "@/lib/jobs/check-all";
import { createTestDb } from "../../helpers/db";

const CONFIRMED = `SHA256:${"a".repeat(43)}`;
const databases: Database[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.$client.close();
  }
});

function setup() {
  const db = createTestDb();
  databases.push(db);
  const alpha = createServer(db, {
    name: "alpha",
    host: "192.0.2.10",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: CONFIRMED,
  });
  const beta = createServer(db, {
    name: "beta",
    host: "192.0.2.11",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: CONFIRMED,
  });
  const gamma = createServer(db, {
    name: "gamma",
    host: "192.0.2.12",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: CONFIRMED,
  });

  return { db, alpha, beta, gamma };
}

describe("runCheckAll", () => {
  it("reports one failed server without hiding created jobs for the others", () => {
    const { db, alpha, beta, gamma } = setup();
    const result = runCheckAll(db, (database: Database, input: CreateJobInput): EnqueueResult => {
      if (input.serverId === beta.id) {
        throw new UpdaterError("SSH_CONNECT_FAILED", "SSH connection failed");
      }

      return enqueueJob(database, input);
    });

    expect(result.jobs).toHaveLength(3);
    expect(result.created).toBe(2);
    expect(result.skipped).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.jobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          serverId: alpha.id,
          serverName: "alpha",
          outcome: "created",
          jobId: expect.any(String),
        }),
        expect.objectContaining({
          serverId: beta.id,
          serverName: "beta",
          outcome: "failed",
          code: "SSH_CONNECT_FAILED",
        }),
        expect.objectContaining({
          serverId: gamma.id,
          serverName: "gamma",
          outcome: "created",
          jobId: expect.any(String),
        }),
      ]),
    );

    const jobs = listJobs(db, {}, { page: 1, pageSize: 50 });
    expect(jobs.total).toBe(2);
    expect(jobs.rows.map((job) => job.serverId).sort()).toEqual([alpha.id, gamma.id].sort());
    expect(jobs.rows.every((job) => job.kind === "check" && job.serviceId === null)).toBe(true);
  });

  it("reports skipped servers from central dedup", () => {
    const { db, alpha } = setup();
    const first = runCheckAll(db);
    expect(first.created).toBe(3);

    const second = runCheckAll(db);
    expect(second.created).toBe(0);
    expect(second.skipped).toBe(3);
    expect(second.jobs.every((job) => job.outcome === "skipped")).toBe(true);
    expect(listJobs(db, { serverId: alpha.id }, { page: 1, pageSize: 50 }).total).toBe(1);
  });
});
