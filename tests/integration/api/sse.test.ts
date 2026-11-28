import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  db: null as unknown,
  runtime: null as unknown,
}));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => state.db,
  };
});

vi.mock("@/lib/runtime", () => ({
  getRuntime: () => state.runtime,
}));

import { GET as DOWNLOAD_LOGS } from "@/app/api/jobs/[id]/logs/download/route";
import { GET as STREAM_LOGS } from "@/app/api/jobs/[id]/logs/route";
import type { Database } from "@/lib/db/client";
import { createJob, finishJob } from "@/lib/db/repositories/jobs";
import { appendJobLog } from "@/lib/db/repositories/logs";
import { createServer } from "@/lib/db/repositories/servers";
import { JobLogBus } from "@/lib/jobs/bus";
import { SSE_HEARTBEAT_MS } from "@/lib/jobs/sse";
import { createTestDb } from "../../helpers/db";

const ORIGIN = "http://updater.local";

function db(): Database {
  return state.db as Database;
}

function context(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

function streamRequest(
  id: string,
  options: { after?: string; lastEventId?: string } = {},
): Request {
  const headers: Record<string, string> = { host: "updater.local" };
  if (options.lastEventId !== undefined) {
    headers["last-event-id"] = options.lastEventId;
  }
  const query = options.after === undefined ? "" : `?after=${encodeURIComponent(options.after)}`;
  return new Request(`${ORIGIN}/api/jobs/${id}/logs${query}`, { headers });
}

function createTestJob() {
  const server = createServer(db(), {
    name: "sse-server",
    host: "192.0.2.10",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:abc",
  });
  return createJob(db(), { kind: "scan", serverId: server.id });
}

interface StreamHandle {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  readText: () => Promise<string>;
  readAll: () => Promise<string>;
}

function streamHandle(response: Response): StreamHandle {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();

  return {
    reader,
    async readText() {
      const result = await reader.read();
      return result.done ? "" : decoder.decode(result.value, { stream: true });
    },
    async readAll() {
      let text = "";
      for (;;) {
        const result = await reader.read();
        if (result.done) {
          return text;
        }
        text += decoder.decode(result.value, { stream: true });
      }
    },
  };
}

beforeEach(() => {
  state.db = createTestDb();
  state.runtime = { bus: new JobLogBus() };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/jobs/[id]/logs", () => {
  it("replays only entries after Last-Event-ID", async () => {
    const job = createTestJob();
    await appendJobLog(db(), job.id, { stream: "stdout", chunk: "one\n", createdAt: 1 });
    await appendJobLog(db(), job.id, { stream: "stderr", chunk: "two\n", createdAt: 2 });
    finishJob(db(), job.id, { status: "succeeded", finishedAt: 3 });

    const response = await STREAM_LOGS(
      streamRequest(job.id, { lastEventId: "1" }),
      context(job.id),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("x-accel-buffering")).toBe("no");

    const stream = streamHandle(response);
    const text = await stream.readAll();

    expect(text).toContain("two");
    expect(text).not.toContain("one");
    expect(text).toContain("event: end");
  });

  it("supports the ?after query parameter", async () => {
    const job = createTestJob();
    await appendJobLog(db(), job.id, { stream: "stdout", chunk: "one\n", createdAt: 1 });
    await appendJobLog(db(), job.id, { stream: "stdout", chunk: "two\n", createdAt: 2 });
    await appendJobLog(db(), job.id, { stream: "stdout", chunk: "three\n", createdAt: 3 });
    finishJob(db(), job.id, { status: "succeeded", finishedAt: 4 });

    const response = await STREAM_LOGS(streamRequest(job.id, { after: "2" }), context(job.id));
    const text = await streamHandle(response).readAll();

    expect(text).toContain("three");
    expect(text).not.toContain("one");
    expect(text).not.toContain("two");
  });

  it("streams live entries, emits end, and unsubscribes", async () => {
    const job = createTestJob();
    const bus = (state.runtime as { bus: JobLogBus }).bus;

    const response = await STREAM_LOGS(streamRequest(job.id), context(job.id));
    expect(bus.subscriberCount(job.id)).toBe(1);

    bus.publish({
      jobId: job.id,
      seq: 1,
      stream: "stdout",
      chunk: "live\n",
      createdAt: 5,
    });
    bus.publishEnd(job.id);

    const stream = streamHandle(response);
    const text = await stream.readAll();

    expect(text).toContain("live");
    expect(text).toContain("event: end");
    expect(bus.subscriberCount(job.id)).toBe(0);
  });

  it("sends a heartbeat comment while a job is still running", async () => {
    vi.useFakeTimers();
    const job = createTestJob();

    const response = await STREAM_LOGS(streamRequest(job.id), context(job.id));
    const stream = streamHandle(response);

    await vi.advanceTimersByTimeAsync(SSE_HEARTBEAT_MS);
    const text = await stream.readText();

    expect(text).toContain(": ping");
    await stream.reader.cancel();
  });

  it("returns 404 for an unknown job", async () => {
    const response = await STREAM_LOGS(streamRequest("missing"), context("missing"));
    expect(response.status).toBe(404);
  });
});

describe("GET /api/jobs/[id]/logs/download", () => {
  it("returns the full log as a text attachment", async () => {
    const job = createTestJob();
    await appendJobLog(db(), job.id, { stream: "stdout", chunk: "one\n", createdAt: 1 });
    await appendJobLog(db(), job.id, { stream: "stderr", chunk: "two\n", createdAt: 2 });

    const response = await DOWNLOAD_LOGS(streamRequest(job.id), context(job.id));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(response.headers.get("content-disposition")).toBe(
      `attachment; filename="job-${job.id}.log"`,
    );
    expect(await response.text()).toBe("one\ntwo\n");
  });

  it("returns 404 for an unknown job", async () => {
    const response = await DOWNLOAD_LOGS(streamRequest("missing"), context("missing"));
    expect(response.status).toBe(404);
  });
});
