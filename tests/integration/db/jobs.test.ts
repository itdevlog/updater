import { describe, expect, it } from "vitest";

import { createBatch, createJob, finishJob, getJob, listJobs } from "@/lib/db/repositories/jobs";
import {
  appendJobLog,
  deleteJobLogsBefore,
  deleteJobsBefore,
  getJobLogText,
  getMaxLogSeq,
  listJobLogsAfter,
} from "@/lib/db/repositories/logs";
import { createServer } from "@/lib/db/repositories/servers";
import { UpdaterError } from "@/lib/errors";

import { createTestDb } from "../../helpers/db";

function createTestServer(db: ReturnType<typeof createTestDb>, index: number) {
  return createServer(db, {
    name: `server-${index}`,
    host: `203.0.113.${index + 1}`,
    username: "root",
    keyFile: "id_ed25519",
  });
}

describe("jobs repository", () => {
  it("creates queued jobs with defaults", () => {
    const db = createTestDb();
    const server = createTestServer(db, 0);

    const job = createJob(db, { kind: "check", serverId: server.id });

    expect(job.id).toHaveLength(21);
    expect(job).toMatchObject({
      kind: "check",
      serverId: server.id,
      serviceId: null,
      batchId: null,
      status: "queued",
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      errorCode: null,
      errorMessage: null,
      logBytes: 0,
      createdBy: "user",
    });
    expect(job.createdAt).toBeGreaterThan(0);
    expect(getJob(db, job.id)).toEqual(job);
  });

  it("creates batches that share one batch id", () => {
    const db = createTestDb();
    const s1 = createTestServer(db, 0);
    const s2 = createTestServer(db, 1);

    const batch = createBatch(db, [
      { kind: "check", serverId: s1.id, createdBy: "user" },
      { kind: "apply", serverId: s2.id, createdBy: "scheduler" },
    ]);

    expect(batch.batchId).toHaveLength(21);
    expect(batch.jobs).toHaveLength(2);
    expect(batch.jobs.map((job) => job.batchId)).toEqual([batch.batchId, batch.batchId]);
    expect(batch.jobs.map((job) => job.status)).toEqual(["queued", "queued"]);
    expect(batch.jobs.map((job) => job.createdBy)).toEqual(["user", "scheduler"]);

    expect(listJobs(db, { batchId: batch.batchId }, { limit: 10, offset: 0 }).total).toBe(2);
  });

  it("returns an empty batch without touching the database", () => {
    const db = createTestDb();

    const batch = createBatch(db, []);

    expect(batch.batchId).toHaveLength(21);
    expect(batch.jobs).toEqual([]);
    expect(listJobs(db, {}, { limit: 10, offset: 0 })).toEqual({ rows: [], total: 0 });
  });

  it("lists jobs newest first with filters, pagination and total", () => {
    const db = createTestDb();
    const s1 = createTestServer(db, 0);
    const s2 = createTestServer(db, 1);

    const first = createJob(db, { kind: "check", serverId: s1.id });
    const second = createJob(db, { kind: "scan", serverId: s2.id });
    const third = createJob(db, { kind: "apply", serverId: s1.id });
    finishJob(db, first.id, { status: "succeeded", finishedAt: 10 });

    const all = listJobs(db, {}, { limit: 10, offset: 0 });
    expect(all.total).toBe(3);
    expect(all.rows.map((row) => row.id)).toEqual([third.id, second.id, first.id]);

    const firstPage = listJobs(db, {}, { limit: 2, offset: 0 });
    expect(firstPage.total).toBe(3);
    expect(firstPage.rows.map((row) => row.id)).toEqual([third.id, second.id]);

    const secondPage = listJobs(db, {}, { limit: 2, offset: 2 });
    expect(secondPage.total).toBe(3);
    expect(secondPage.rows.map((row) => row.id)).toEqual([first.id]);

    expect(
      listJobs(db, { serverId: s1.id }, { limit: 10, offset: 0 }).rows.map((r) => r.id),
    ).toEqual([third.id, first.id]);
    expect(listJobs(db, { kind: "scan" }, { limit: 10, offset: 0 }).rows.map((r) => r.id)).toEqual([
      second.id,
    ]);
    expect(
      listJobs(db, { status: "succeeded" }, { limit: 10, offset: 0 }).rows.map((r) => r.id),
    ).toEqual([first.id]);
    expect(listJobs(db, { status: "failed" }, { limit: 10, offset: 0 })).toEqual({
      rows: [],
      total: 0,
    });
  });

  it("finishes jobs with status, exit code and error details", () => {
    const db = createTestDb();
    const server = createTestServer(db, 0);

    const failed = createJob(db, { kind: "check", serverId: server.id });
    const updated = finishJob(db, failed.id, {
      status: "failed",
      exitCode: 127,
      errorCode: "COMMAND_FAILED",
      errorMessage: "command exited with 127",
      finishedAt: 500,
    });

    expect(updated).toMatchObject({
      id: failed.id,
      status: "failed",
      exitCode: 127,
      errorCode: "COMMAND_FAILED",
      errorMessage: "command exited with 127",
      finishedAt: 500,
    });
    expect(getJob(db, failed.id)).toEqual(updated);

    const succeeded = createJob(db, { kind: "check", serverId: server.id });
    finishJob(db, succeeded.id, { status: "succeeded", finishedAt: 600 });
    expect(getJob(db, succeeded.id)).toMatchObject({
      status: "succeeded",
      exitCode: null,
      errorCode: null,
      errorMessage: null,
      finishedAt: 600,
    });
  });

  it("appends logs with monotonically increasing per-job sequence numbers", () => {
    const db = createTestDb();
    const server = createTestServer(db, 0);
    const job = createJob(db, { kind: "scan", serverId: server.id });
    const other = createJob(db, { kind: "scan", serverId: server.id });

    expect(getMaxLogSeq(db, job.id)).toBe(0);
    expect(getJobLogText(db, job.id)).toBe("");

    expect(appendJobLog(db, job.id, { stream: "stdout", chunk: "one\n", createdAt: 100 })).toBe(1);
    expect(appendJobLog(db, job.id, { stream: "stderr", chunk: "привет", createdAt: 200 })).toBe(2);
    expect(appendJobLog(db, job.id, { stream: "system", chunk: "$ ls\n" })).toBe(3);

    expect(getMaxLogSeq(db, job.id)).toBe(3);
    expect(appendJobLog(db, other.id, { stream: "stdout", chunk: "other" })).toBe(1);

    const expectedBytes =
      Buffer.byteLength("one\n", "utf8") +
      Buffer.byteLength("привет", "utf8") +
      Buffer.byteLength("$ ls\n", "utf8");
    expect(getJob(db, job.id)?.logBytes).toBe(expectedBytes);

    expect(getJobLogText(db, job.id)).toBe("one\nпривет$ ls\n");

    const all = listJobLogsAfter(db, job.id, 0, 10);
    expect(all.map((row) => row.seq)).toEqual([1, 2, 3]);
    expect(all.map((row) => row.stream)).toEqual(["stdout", "stderr", "system"]);
    expect(all[0]?.createdAt).toBe(100);

    expect(listJobLogsAfter(db, job.id, 1, 10).map((row) => row.seq)).toEqual([2, 3]);
    expect(listJobLogsAfter(db, job.id, 0, 1).map((row) => row.seq)).toEqual([1]);
    expect(listJobLogsAfter(db, job.id, 3, 10)).toEqual([]);
  });

  it("rejects log entries for unknown jobs", () => {
    const db = createTestDb();

    try {
      appendJobLog(db, "missing-job", { stream: "stdout", chunk: "x" });
      expect.unreachable("expected appendJobLog to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(UpdaterError);
      expect((error as UpdaterError).code).toBe("NOT_FOUND");
    }
  });

  it("deletes log rows before a timestamp without changing logBytes", () => {
    const db = createTestDb();
    const server = createTestServer(db, 0);
    const job = createJob(db, { kind: "scan", serverId: server.id });

    appendJobLog(db, job.id, { stream: "stdout", chunk: "old", createdAt: 100 });
    appendJobLog(db, job.id, { stream: "stdout", chunk: "new", createdAt: 200 });
    const logBytes = getJob(db, job.id)?.logBytes;

    expect(deleteJobLogsBefore(db, 200)).toBe(1);
    expect(listJobLogsAfter(db, job.id, 0, 10).map((row) => row.chunk)).toEqual(["new"]);
    expect(getJob(db, job.id)?.logBytes).toBe(logBytes);
    expect(deleteJobLogsBefore(db, 0)).toBe(0);
  });

  it("deletes old jobs and cascades their logs", () => {
    const db = createTestDb();
    const server = createTestServer(db, 0);
    const job = createJob(db, { kind: "scan", serverId: server.id });
    appendJobLog(db, job.id, { stream: "stdout", chunk: "hello" });

    expect(deleteJobsBefore(db, 0)).toBe(0);
    expect(deleteJobsBefore(db, Date.now() + 1000)).toBe(1);
    expect(getJob(db, job.id)).toBeUndefined();
    expect(getMaxLogSeq(db, job.id)).toBe(0);
  });
});
