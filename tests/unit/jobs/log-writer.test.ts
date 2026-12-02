import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../helpers/db";
import type { Database } from "@/lib/db";
import { createServer } from "@/lib/db/repositories/servers";
import { enqueueJob } from "@/lib/db/repositories/jobs";
import { getJobLogText, getMaxLogSeq } from "@/lib/db/repositories/logs";
import { getJob } from "@/lib/db/repositories/jobs";
import { JobLogBus, type JobLogEvent } from "@/lib/jobs/bus";
import { JobLogWriter } from "@/lib/jobs/log-writer";

const NOW = 1_700_000_000_000;
const TRUNCATION_MARKER = "[log truncated]";

describe("JobLogWriter", () => {
  const databases: Database[] = [];

  afterEach(() => {
    vi.useRealTimers();
    for (const db of databases.splice(0)) {
      db.$client.close();
    }
  });

  function setup() {
    const db = createTestDb();
    databases.push(db);
    const server = createServer(db, {
      name: "log-server",
      host: "198.51.100.10",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:" + "a".repeat(43),
    });
    const job = enqueueJob(db, { kind: "scan", serverId: server.id }).job;

    return { db, job, bus: new JobLogBus() };
  }

  it("truncates in UTF-8 bytes with exactly one marker and keeps the sequence", async () => {
    const { db, job, bus } = setup();
    const log = new JobLogWriter(db, job.id, bus, 20, () => NOW);

    log.stdout("1234567890");
    log.stdout("abcdefghij");
    log.stdout("after-limit");
    log.stdout("🙂");
    await log.close();

    const text = getJobLogText(db, job.id);

    expect(text).toContain("[log truncated]");
    expect(text.split(TRUNCATION_MARKER)).toHaveLength(2);
    expect(text).toContain("1234567890abcdefghij");
    expect(text).not.toContain("after-limit");
    expect(text).not.toContain("🙂");
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(
      20 + Buffer.byteLength(TRUNCATION_MARKER, "utf8"),
    );
    expect(getMaxLogSeq(db, job.id)).toBe(4);
    expect(getJob(db, job.id)?.logBytes).toBe(Buffer.byteLength(text, "utf8"));
  });

  it("counts emoji as four UTF-8 bytes rather than two characters", async () => {
    const { db, job, bus } = setup();
    const log = new JobLogWriter(db, job.id, bus, 7, () => NOW);

    log.stdout("🙂");
    log.stdout("🙂");
    log.stdout("ok");
    await log.close();

    const text = getJobLogText(db, job.id);
    expect(text).toContain(TRUNCATION_MARKER);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(
      7 + Buffer.byteLength(TRUNCATION_MARKER, "utf8"),
    );
  });

  it("buffers up to 50 entries and flushes after 100 ms", async () => {
    vi.useFakeTimers();
    const { db, job, bus } = setup();
    const log = new JobLogWriter(db, job.id, bus, 10_000, () => NOW);

    for (let index = 0; index < 49; index += 1) {
      log.stdout(`${index}\n`);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(getMaxLogSeq(db, job.id)).toBe(0);

    await vi.advanceTimersByTimeAsync(99);
    expect(getMaxLogSeq(db, job.id)).toBe(0);

    log.stdout("49\n");
    await vi.advanceTimersByTimeAsync(0);
    expect(getMaxLogSeq(db, job.id)).toBe(50);

    log.stdout("next\n");
    await vi.advanceTimersByTimeAsync(99);
    expect(getMaxLogSeq(db, job.id)).toBe(50);
    await vi.advanceTimersByTimeAsync(1);
    expect(getMaxLogSeq(db, job.id)).toBe(51);

    await log.close();
    await log.close();
    expect(getMaxLogSeq(db, job.id)).toBe(51);
  });

  it("survives a background flush failure and still rejects close", async () => {
    const { db, job, bus } = setup();
    const writer = new JobLogWriter(db, job.id, bus, 10 * 1024 * 1024, () => NOW);
    db.$client.exec("DROP TABLE job_logs");

    writer.info("first background flush fails");
    await new Promise((resolve) => setTimeout(resolve, 150));
    writer.info("the writer still accepts later work");

    await expect(writer.close()).rejects.toBeTruthy();
  });

  it("flushes and publishes end exactly once even when close is called twice", async () => {
    const { db, job, bus } = setup();
    const events: JobLogEvent[] = [];
    bus.subscribe(job.id, (event) => {
      events.push(event);
    });
    const log = new JobLogWriter(db, job.id, bus, 10_000, () => NOW);

    log.system("starting");
    log.command("uname -m");
    log.stdout("out\n");
    log.stderr("err\n");
    log.info("info");

    await Promise.all([log.close(), log.close()]);
    await settle();

    expect(getMaxLogSeq(db, job.id)).toBe(5);
    expect(events.filter((event) => event.type === "end")).toHaveLength(1);
    expect(events.filter((event) => event.type === "entry")).toHaveLength(5);
    expect(events.at(-1)?.type).toBe("end");

    // Writes after close are dropped instead of throwing or extending the log.
    log.stdout("late");
    await log.close();
    expect(getMaxLogSeq(db, job.id)).toBe(5);
    expect(getJobLogText(db, job.id)).not.toContain("late");
  });
});

describe("JobLogBus", () => {
  it("delivers entries in order and then one end event", async () => {
    const bus = new JobLogBus();
    const events: JobLogEvent[] = [];

    bus.subscribe("job", (event) => {
      events.push(event);
    });
    bus.publish("job", {
      seq: 1,
      stream: "stdout",
      chunk: "one\n",
      createdAt: NOW,
    });
    bus.publish("job", {
      seq: 2,
      stream: "stderr",
      chunk: "two\n",
      createdAt: NOW,
    });
    bus.publishEnd("job");
    await settle();

    expect(events.map((event) => event.type)).toEqual(["entry", "entry", "end"]);
    expect(events[0]).toMatchObject({ type: "entry", entry: { seq: 1 } });
    expect(events[1]).toMatchObject({ type: "entry", entry: { seq: 2 } });
  });

  it("closes an overflowing slow subscriber and reports a reconnectable error", async () => {
    const bus = new JobLogBus();
    const events: JobLogEvent[] = [];
    const subscription = bus.subscribe(
      "job",
      (event) => {
        events.push(event);
      },
      { maxBuffered: 1 },
    );

    bus.publish("job", { seq: 1, stream: "stdout", chunk: "one", createdAt: NOW });
    bus.publish("job", { seq: 2, stream: "stdout", chunk: "two", createdAt: NOW });
    await settle();

    expect(subscription.closed).toBe(true);
    const errors = events.filter((event) => event.type === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      type: "error",
      error: { code: "INTERNAL" },
    });

    bus.publish("job", { seq: 3, stream: "stdout", chunk: "three", createdAt: NOW });
    await settle();
    expect(events.filter((event) => event.type === "entry")).toHaveLength(0);
  });

  it("stops delivering after unsubscribe", async () => {
    const bus = new JobLogBus();
    const events: JobLogEvent[] = [];
    const subscription = bus.subscribe("job", (event) => {
      events.push(event);
    });

    subscription.unsubscribe();
    bus.publish("job", { seq: 1, stream: "stdout", chunk: "one", createdAt: NOW });
    await settle();

    expect(events).toHaveLength(0);
    expect(subscription.closed).toBe(true);
  });
});

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}
