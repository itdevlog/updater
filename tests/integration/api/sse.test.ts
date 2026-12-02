import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as cancelRoute } from "@/app/api/jobs/[id]/cancel/route";
import { GET as downloadRoute } from "@/app/api/jobs/[id]/logs/download/route";
import { GET as logsRoute } from "@/app/api/jobs/[id]/logs/route";
import { POST as retryRoute } from "@/app/api/jobs/[id]/retry/route";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { enqueueJob, getJob } from "@/lib/db/repositories/jobs";
import { appendJobLog, getJobLogText } from "@/lib/db/repositories/logs";
import { createServer } from "@/lib/db/repositories/servers";
import { jobLogs, jobs, servers, type JobRow } from "@/lib/db/schema";
import {
  JobLogBus,
  type JobLogEvent,
  type JobLogListener,
  type JobLogSubscription,
} from "@/lib/jobs/bus";
import { createJobLogStream, type JobLogBusLike } from "@/lib/jobs/sse";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://local";
const NOW = 1_700_000_500_000;

let dataDir: string;
let db: Database;
let token: string;
let hostCounter = 0;

interface SseEvent {
  id?: string;
  event: string;
  data: string;
}

type SseResult = SseEvent[] & { closed: boolean };

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-sse-api-"));
  const keysDir = path.join(dataDir, "keys");
  fs.mkdirSync(keysDir, { mode: 0o700 });

  process.env.ADMIN_PASSWORD = "admin-password-123";
  process.env.SESSION_SECRET = SECRET;
  process.env.DATABASE_PATH = path.join(dataDir, "updater.db");
  process.env.KEYS_DIR = keysDir;
  process.env.MIGRATIONS_DIR = MIGRATIONS_DIR;
  process.env.TRUST_PROXY = "false";
  process.env.COOKIE_SECURE = "false";

  db = getDb();
  token = await createSessionToken(SECRET);
});

afterAll(() => {
  try {
    db.$client.close();
  } catch {
    // The shared connection may already be closed by a failing test.
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  db.delete(servers).run();
  mutationRateLimiter.reset("admin:local");
  hostCounter = 0;
});

function request(pathname: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("cookie", `${SESSION_COOKIE}=${token}`);
  if (init.method !== undefined && init.method !== "GET") {
    headers.set("origin", BASE_URL);
  }

  return new Request(`${BASE_URL}${pathname}`, { ...init, headers });
}

function requestWithLastEventId(id: string, value: string): Request {
  return request(`/api/jobs/${id}/logs`, { headers: { "Last-Event-ID": value } });
}

function jobParams(id: string) {
  return { params: Promise.resolve({ id }) };
}

function createTestJob(status: "queued" | "running" | "succeeded" = "queued"): JobRow {
  hostCounter += 1;
  const server = createServer(db, {
    name: `sse-server-${hostCounter}`,
    host: `192.0.2.${hostCounter + 10}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:" + "e".repeat(43),
  });
  const job = enqueueJob(db, { kind: "scan", serverId: server.id }).job;

  if (status !== "queued") {
    db.update(jobs)
      .set({
        status,
        startedAt: NOW,
        ...(status === "succeeded" ? { finishedAt: NOW } : {}),
      })
      .where(eq(jobs.id, job.id))
      .run();
  }

  return getJob(db, job.id) as JobRow;
}

async function collectSse(options: {
  job: JobRow;
  after?: number;
  backlogSeq?: number[];
  liveDuringBacklogSeq?: number[];
  endDuringBacklog?: boolean;
  finishBetweenBacklogAndLive?: boolean;
  maxBuffered?: number;
}): Promise<SseResult> {
  const bus = new JobLogBus();
  const after = options.after ?? 0;

  for (const seq of options.backlogSeq ?? []) {
    if (seq > 0 && getSeqExists(options.job.id, seq) === false) {
      appendJobLog(db, options.job.id, {
        stream: "stdout",
        chunk: `backlog-${seq}\n`,
        createdAt: seq,
      });
    }
  }

  const opened = createJobLogStream({
    db,
    bus,
    jobId: options.job.id,
    afterSeq: after,
    heartbeatMs: 60_000,
    ...(options.maxBuffered === undefined ? {} : { maxBuffered: options.maxBuffered }),
    hooks: {
      afterSubscribe: () => {
        for (const seq of options.liveDuringBacklogSeq ?? []) {
          bus.publish(options.job.id, {
            seq,
            stream: "stdout",
            chunk: `live-${seq}\n`,
            createdAt: seq,
          });
        }
        if (options.endDuringBacklog === true) {
          bus.publishEnd(options.job.id);
        }
      },
      afterBacklog: () => {
        if (options.finishBetweenBacklogAndLive === true) {
          db.update(jobs)
            .set({ status: "succeeded", finishedAt: NOW })
            .where(eq(jobs.id, options.job.id))
            .run();
        }
      },
    },
  });

  return readSseStream(opened.stream);
}

async function readSseStream(stream: ReadableStream<Uint8Array>): Promise<SseResult> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const events: SseEvent[] = [];
  let buffer = "";
  let closed = false;

  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      closed = true;
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    buffer = drainSse(buffer, events);
  }

  const result = events as SseResult;
  result.closed = closed;

  return result;
}

class DeferredJobLogBus implements JobLogBusLike {
  private listener: JobLogListener | undefined;
  private closed = false;
  private readonly pending: JobLogEvent[] = [];

  get pendingCount(): number {
    return this.pending.length;
  }

  queue(event: JobLogEvent): void {
    this.pending.push(event);
  }

  subscribe(_jobId: string, listener: JobLogListener): JobLogSubscription {
    this.listener = listener;
    this.closed = false;

    return {
      get closed(): boolean {
        return this.closed;
      },
      unsubscribe: () => {
        this.closed = true;
      },
    };
  }

  deliver(event: JobLogEvent): void {
    if (!this.closed) {
      void this.listener?.(event);
    }
  }
}

async function settleMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function getSeqExists(jobId: string, seq: number): boolean {
  return (
    db
      .select()
      .from(jobLogs)
      .where(and(eq(jobLogs.jobId, jobId), eq(jobLogs.seq, seq)))
      .get() !== undefined
  );
}

function drainSse(buffer: string, events: SseEvent[]): string {
  for (;;) {
    const separator = buffer.indexOf("\n\n");
    if (separator < 0) {
      return buffer;
    }
    const raw = buffer.slice(0, separator);
    buffer = buffer.slice(separator + 2);
    const parsed = parseSseEvent(raw);
    if (parsed !== undefined) {
      events.push(parsed);
    }
  }
}

function parseSseEvent(raw: string): SseEvent | undefined {
  let id: string | undefined;
  let event = "message";
  const data: string[] = [];

  for (const line of raw.split("\n")) {
    if (line.startsWith(":")) {
      continue;
    }
    const separator = line.indexOf(":");
    if (separator < 0) {
      continue;
    }
    const field = line.slice(0, separator);
    const value = line.slice(separator + 1).replace(/^ /, "");

    if (field === "id") {
      id = value;
    } else if (field === "event") {
      event = value;
    } else if (field === "data") {
      data.push(value);
    }
  }

  if (data.length === 0) {
    return undefined;
  }

  return {
    ...(id === undefined ? {} : { id }),
    event,
    data: data.join("\n"),
  };
}

describe("GET /api/jobs/[id]/logs", () => {
  it("replays only entries after a valid Last-Event-ID", async () => {
    const job = createTestJob("succeeded");
    await appendJobLog(db, job.id, { stream: "stdout", chunk: "one\n", createdAt: 1 });
    await appendJobLog(db, job.id, { stream: "stderr", chunk: "two\n", createdAt: 2 });

    const response = await logsRoute(requestWithLastEventId(job.id, "1"), jobParams(job.id));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("x-accel-buffering")).toBe("no");

    const reader = response.body!.getReader();
    const text = new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain("two");
    expect(text).not.toContain("one");
    await reader.cancel();
  });

  it("rejects an invalid Last-Event-ID with HTTP 400", async () => {
    const job = createTestJob("running");
    const response = await logsRoute(
      requestWithLastEventId(job.id, "not-a-number"),
      jobParams(job.id),
    );
    expect(response.status).toBe(400);
  });

  it("requires an authenticated administrator", async () => {
    const job = createTestJob("running");
    const response = await logsRoute(
      new Request(`${BASE_URL}/api/jobs/${job.id}/logs`),
      jobParams(job.id),
    );
    expect(response.status).toBe(401);
  });

  it("returns 404 for an unknown job", async () => {
    const response = await logsRoute(requestWithLastEventId("missing", "0"), jobParams("missing"));
    expect(response.status).toBe(404);
  });

  it("deduplicates an entry published while the backlog is being read", async () => {
    const job = createTestJob("succeeded");
    const raced = await collectSse({
      job,
      after: 0,
      backlogSeq: [1, 2],
      liveDuringBacklogSeq: [2],
    });

    expect(raced.filter((event) => event.id === "2")).toHaveLength(1);
    expect(raced.at(-1)?.event).toBe("end");
  });

  it("delivers a published end event even before the terminal database write", async () => {
    const job = createTestJob("running");
    await appendJobLog(db, job.id, { stream: "stdout", chunk: "one\n", createdAt: 1 });

    const ended = await collectSse({
      job,
      after: 0,
      endDuringBacklog: true,
    });

    expect(ended.map((event) => event.id)).toContain("1");
    expect(ended.at(-1)?.event).toBe("end");
  });

  it("still emits end when the job finishes between backlog and live", async () => {
    const job = createTestJob("running");
    await appendJobLog(db, job.id, { stream: "stdout", chunk: "one\n", createdAt: 1 });

    const ended = await collectSse({
      job,
      after: 0,
      finishBetweenBacklogAndLive: true,
    });

    expect(ended.at(-1)?.event).toBe("end");
  });

  it("drains final rows after terminal status before end when bus delivery is still pending", async () => {
    const job = createTestJob("running");
    await appendJobLog(db, job.id, { stream: "stdout", chunk: "one\n", createdAt: 1 });
    const bus = new DeferredJobLogBus();

    const opened = createJobLogStream({
      db,
      bus,
      jobId: job.id,
      afterSeq: 0,
      heartbeatMs: 60_000,
      hooks: {
        beforeTerminalCheck: () => {
          for (const seq of [2, 3, 4]) {
            appendJobLog(db, job.id, {
              stream: "stdout",
              chunk: `final-${seq}\n`,
              createdAt: seq,
            });
            bus.queue({
              type: "entry",
              entry: {
                jobId: job.id,
                seq,
                stream: "stdout",
                chunk: `final-${seq}\n`,
                createdAt: seq,
              },
            });
          }
          db.update(jobs)
            .set({ status: "succeeded", finishedAt: NOW })
            .where(eq(jobs.id, job.id))
            .run();
        },
      },
    });

    const final = await readSseStream(opened.stream);
    const ids = final.filter((event) => event.event === "log").map((event) => event.id);

    expect(ids).toEqual(["1", "2", "3", "4"]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(final.at(-1)?.event).toBe("end");
    expect(final.closed).toBe(true);
    expect(bus.pendingCount).toBe(3);
  });

  it("overflows its own bounded queue when a slow reader falls behind after backlog", async () => {
    const job = createTestJob("running");
    const bus = new JobLogBus();
    let readyResolve!: () => void;
    const ready = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });
    let releaseResolve!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });

    const opened = createJobLogStream({
      db,
      bus,
      jobId: job.id,
      afterSeq: 0,
      maxBuffered: 2,
      heartbeatMs: 60_000,
      hooks: {
        beforeTerminalCheck: async () => {
          readyResolve();
          await release;
          db.update(jobs)
            .set({ status: "succeeded", finishedAt: NOW })
            .where(eq(jobs.id, job.id))
            .run();
        },
      },
    });

    await ready;
    for (const seq of [1, 2, 3]) {
      bus.publish(job.id, {
        seq,
        stream: "stdout",
        chunk: `slow-${seq}\n`,
        createdAt: seq,
      });
      await settleMicrotasks();
    }
    releaseResolve();

    const slow = await readSseStream(opened.stream);

    expect(slow.closed).toBe(true);
    expect(slow.at(-1)?.event).toBe("overflow");
    expect(slow.some((event) => event.event === "end")).toBe(false);
    expect(slow.filter((event) => event.event === "log").length).toBeLessThanOrEqual(2);
  });

  it("closes an overflowing slow subscriber so it can reconnect", async () => {
    const job = createTestJob("succeeded");

    const overflow = await collectSse({
      job,
      maxBuffered: 1,
      liveDuringBacklogSeq: [2, 3],
    });

    expect(overflow.closed).toBe(true);
    expect(overflow.at(-1)?.event).toBe("overflow");
    expect(overflow.some((event) => event.event === "end")).toBe(false);
  });

  it("resumes from the requested sequence", async () => {
    const job = createTestJob("succeeded");
    await appendJobLog(db, job.id, { stream: "stdout", chunk: "one\n", createdAt: 1 });
    await appendJobLog(db, job.id, { stream: "stdout", chunk: "two\n", createdAt: 2 });
    await appendJobLog(db, job.id, { stream: "stdout", chunk: "three\n", createdAt: 3 });

    const resumed = await collectSse({ job, after: 1 });
    expect(resumed.map((event) => event.id)).toContain("3");
    expect(resumed.map((event) => event.id)).not.toContain("1");
  });

  it("sends a heartbeat without an id and cleans up on abort", async () => {
    vi.useFakeTimers();
    const job = createTestJob("running");
    const bus = new JobLogBus();
    const controller = new AbortController();
    const opened = createJobLogStream({
      db,
      bus,
      jobId: job.id,
      afterSeq: 0,
      heartbeatMs: 100,
      signal: controller.signal,
    });

    expect(bus.subscriberCount(job.id)).toBe(1);

    const reader = opened.stream.getReader();
    const pending = reader.read();
    await vi.advanceTimersByTimeAsync(100);
    const first = await pending;
    const heartbeat = new TextDecoder().decode(first.value);

    expect(heartbeat).toBe(": ping\n\n");
    expect(heartbeat).not.toContain("id:");

    controller.abort();
    expect(bus.subscriberCount(job.id)).toBe(0);

    expect((await reader.read()).done).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
  });
});

describe("GET /api/jobs/[id]/logs/download", () => {
  it("downloads the complete log as plain text for the administrator", async () => {
    const job = createTestJob("succeeded");
    await appendJobLog(db, job.id, {
      stream: "stdout",
      chunk: "\u001b[31mone\u001b[0m\n",
      createdAt: 1,
    });
    await appendJobLog(db, job.id, { stream: "stderr", chunk: "two\n", createdAt: 2 });

    const response = await downloadRoute(
      request(`/api/jobs/${job.id}/logs/download`),
      jobParams(job.id),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(await response.text()).toBe("one\ntwo\n");
    expect(await Promise.resolve(getJobLogText(db, job.id))).toContain("\u001b[31m");
  });

  it("rejects unauthenticated downloads", async () => {
    const job = createTestJob("succeeded");
    const response = await downloadRoute(
      new Request(`${BASE_URL}/api/jobs/${job.id}/logs/download`),
      jobParams(job.id),
    );
    expect(response.status).toBe(401);
  });
});

describe("POST /api/jobs/[id]/cancel", () => {
  it("atomically cancels a queued apply job", async () => {
    const job = insertJob("queued", "apply");

    const response = await cancelRoute(
      request(`/api/jobs/${job.id}/cancel`, { method: "POST" }),
      jobParams(job.id),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { job: { status: string } };
    expect(body.job.status).toBe("cancelled");
    expect(getJob(db, job.id)).toMatchObject({
      status: "cancelled",
      finishedAt: expect.any(Number),
    });
  });

  it("requests cancellation of a running read-only job", async () => {
    const job = insertJob("running", "check");

    const response = await cancelRoute(
      request(`/api/jobs/${job.id}/cancel`, { method: "POST" }),
      jobParams(job.id),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { job: { status: string; cancelRequestedAt: number } };
    expect(body.job.status).toBe("running");
    expect(body.job.cancelRequestedAt).toBeGreaterThan(0);
    expect(getJob(db, job.id)).toMatchObject({ status: "running" });
  });

  it("rejects cancellation of a running apply job with 409", async () => {
    const job = insertJob("running", "apply");

    const response = await cancelRoute(
      request(`/api/jobs/${job.id}/cancel`, { method: "POST" }),
      jobParams(job.id),
    );
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "JOB_NOT_CANCELLABLE",
    );
    expect(getJob(db, job.id)).toMatchObject({ status: "running", cancelRequestedAt: null });
  });
});

describe("POST /api/jobs/[id]/retry", () => {
  it("creates a new read-only job and leaves the old job unchanged", async () => {
    const job = insertJob("succeeded", "check");

    const response = await retryRoute(
      request(`/api/jobs/${job.id}/retry`, { method: "POST" }),
      jobParams(job.id),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      outcome: string;
      job: { id: string; kind: string; status: string };
    };
    expect(body.outcome).toBe("created");
    expect(body.job.id).not.toBe(job.id);
    expect(body.job).toMatchObject({ kind: "check", status: "queued" });
    expect(getJob(db, job.id)).toMatchObject({ status: "succeeded", finishedAt: job.finishedAt });
  });

  it("reports a duplicate retry without changing the old or active job", async () => {
    const job = insertJob("succeeded", "check");
    const active = enqueueJob(db, { kind: "check", serverId: job.serverId }).job;

    const response = await retryRoute(
      request(`/api/jobs/${job.id}/retry`, { method: "POST" }),
      jobParams(job.id),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      outcome: string;
      retryOf: string;
      job: { id: string; status: string };
    };
    expect(body.outcome).toBe("duplicate");
    expect(body.retryOf).toBe(job.id);
    expect(body.job).toMatchObject({ id: active.id, status: "queued" });
    expect(getJob(db, job.id)).toMatchObject({ status: "succeeded", finishedAt: job.finishedAt });
  });

  it("refuses to retry an apply job without a new preview", async () => {
    const job = insertJob("failed", "apply");

    const response = await retryRoute(
      request(`/api/jobs/${job.id}/retry`, { method: "POST" }),
      jobParams(job.id),
    );
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "APPLY_RETRY_REQUIRES_PREVIEW",
    );
    expect(getJob(db, job.id)?.status).toBe("failed");
  });

  it("rejects retry of an active job", async () => {
    const job = insertJob("running", "check");

    const response = await retryRoute(
      request(`/api/jobs/${job.id}/retry`, { method: "POST" }),
      jobParams(job.id),
    );
    expect(response.status).toBe(400);
  });
});

function insertJob(status: string, kind: string): JobRow {
  hostCounter += 1;
  const server = createServer(db, {
    name: `job-server-${hostCounter}`,
    host: `198.51.100.${hostCounter + 20}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:" + "f".repeat(43),
  });

  const id = `job-${status}-${kind}-${hostCounter}`;
  db.insert(jobs)
    .values({
      id,
      kind,
      serverId: server.id,
      status,
      createdAt: NOW + hostCounter,
      ...(status === "running" ? { startedAt: NOW } : {}),
      ...(status === "succeeded" || status === "failed" ? { finishedAt: NOW + 1 } : {}),
    })
    .run();

  return getJob(db, id) as JobRow;
}
