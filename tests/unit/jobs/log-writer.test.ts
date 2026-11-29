import { describe, expect, it } from "vitest";

import { createJob, getJob } from "@/lib/db/repositories/jobs";
import { getJobLogText, listJobLogsAfter } from "@/lib/db/repositories/logs";
import { createServer } from "@/lib/db/repositories/servers";
import { JobLogBus, type JobLogEvent } from "@/lib/jobs/bus";
import { JobLogWriter } from "@/lib/jobs/log-writer";

import { createTestDb } from "../../helpers/db";

function setup(maxBytes?: number) {
  const db = createTestDb();
  const server = createServer(db, {
    name: "vps-1",
    host: "192.0.2.10",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:abc",
  });
  const job = createJob(db, { kind: "scan", serverId: server.id });
  const bus = new JobLogBus();

  return { db, job, bus, log: new JobLogWriter(db, job.id, bus, maxBytes, () => 1) };
}

describe("JobLogWriter", () => {
  it("stops writing at the byte limit and appends the truncation marker once", () => {
    const { db, job, log } = setup(20);

    log.stdout("1234567890");
    log.stdout("abcdefghij");
    log.stdout("after-limit");

    const text = getJobLogText(db, job.id);
    expect(text).toContain("1234567890abcdefghij");
    expect(text).not.toContain("after-limit");
    expect(text).toContain("[log truncated]");
    expect(text.indexOf("[log truncated]")).toBe(20);

    // No further growth, and no duplicate marker.
    log.stdout("more");
    log.command("ls");
    expect(getJobLogText(db, job.id)).toBe(text);
    expect(text.match(/\[log truncated\]/g)).toHaveLength(1);
    expect(getJob(db, job.id)?.logBytes).toBe(35);
  });

  it("writes the marker immediately when the first chunk exceeds the limit", () => {
    const { db, job, log } = setup(4);

    log.stdout("too long");

    const text = getJobLogText(db, job.id);
    expect(text).toBe("[log truncated]");
    expect(text).not.toContain("too long");
  });

  it("prefixes system and command lines and marks stderr", () => {
    const { db, job, log } = setup();

    log.system("starting scan");
    log.command("apt-get update");
    log.stdout("plain output\n");
    log.stderr("something failed\n");
    log.info("legacy info");

    const text = getJobLogText(db, job.id);
    expect(text).toContain("[system] starting scan\n");
    expect(text).toContain("$ apt-get update\n");
    expect(text).toContain("plain output\n");
    expect(text).toContain("[stderr] something failed\n");
    expect(text).toContain("[system] legacy info\n");

    expect(listJobLogsAfter(db, job.id, 0).map((row) => row.stream)).toEqual([
      "system",
      "system",
      "stdout",
      "stderr",
      "system",
    ]);
  });

  it("publishes every appended entry and an end event", () => {
    const { db, job, bus, log } = setup();
    const events: JobLogEvent[] = [];

    const unsubscribe = bus.subscribe(job.id, (event) => events.push(event));
    log.stdout("one");
    log.system("two");

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      type: "log",
      entry: { jobId: job.id, seq: 1, stream: "stdout", chunk: "one" },
    });
    expect(events[1]).toMatchObject({
      type: "log",
      entry: { jobId: job.id, seq: 2, stream: "system" },
    });

    bus.publishEnd(job.id);
    expect(events[2]).toEqual({ type: "end" });

    unsubscribe();
    log.stdout("three");
    bus.publishEnd(job.id);
    expect(events).toHaveLength(3);

    // Unrelated jobs never receive these events.
    const other = createJob(db, { kind: "scan", serverId: job.serverId });
    const otherEvents: JobLogEvent[] = [];
    bus.subscribe(other.id, (event) => otherEvents.push(event));
    log.stdout("four");
    expect(otherEvents).toEqual([]);
  });

  it("isolates a throwing subscriber from other subscribers and the writer", () => {
    const { db, job, bus, log } = setup();
    const events: JobLogEvent[] = [];

    bus.subscribe(job.id, () => {
      throw new Error("SSE controller closed");
    });
    bus.subscribe(job.id, (event) => events.push(event));

    expect(() => log.stdout("still written")).not.toThrow();
    expect(() => bus.publishEnd(job.id)).not.toThrow();

    expect(events.map((event) => event.type)).toEqual(["log", "end"]);
    expect(getJobLogText(db, job.id)).toContain("still written");
  });

  it("does not write empty chunks", () => {
    const { db, job, log } = setup();

    log.stdout("");

    expect(listJobLogsAfter(db, job.id, 0)).toEqual([]);
    expect(getJob(db, job.id)?.logBytes).toBe(0);
  });
});
