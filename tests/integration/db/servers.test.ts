import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { afterEach, describe, expect, it } from "vitest";
import { checkHealth } from "@/lib/health";
import {
  createServer,
  deleteServer,
  getServer,
  listServers,
  setServerCheckTimes,
  setServerFingerprint,
  updateServer,
  updateServerDiscovery,
  updateServerStatus,
} from "@/lib/db/repositories/servers";
import { getSettings, updateSettings } from "@/lib/db/repositories/settings";
import { jobLogs, jobs, packageUpdates, services } from "@/lib/db/schema";
import { createTestDb, createTestFileDb, type TestFileDb } from "../../helpers/db";

const BASE_INPUT = {
  name: "vps-1",
  host: "192.0.2.10",
  username: "root",
  keyFile: "id_ed25519",
  hostKeyFingerprint: "SHA256:abc",
  tags: ["prod"],
};

describe("server repository and database foundation", () => {
  let fileDb: TestFileDb | undefined;

  afterEach(() => {
    fileDb?.cleanup();
    fileDb = undefined;
  });

  it("supports the required server, settings, health, and pragma flow", () => {
    const db = createTestDb();
    const input = {
      name: "vps-1",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:abc",
      tags: ["prod"],
    };

    const server = createServer(db, input);
    expect(getServer(db, server.id)?.name).toBe("vps-1");
    expect(() => createServer(db, input)).toThrow();
    expect(getSettings(db).globalConcurrency).toBe(3);
    expect(updateSettings(db, { globalConcurrency: 5 }).globalConcurrency).toBe(5);
    expect(checkHealth(db)).toEqual({ status: "ok" });

    // `:memory:` cannot use WAL; file-backed WAL is asserted in the next test.
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(db.pragma("busy_timeout", { simple: true })).toBeGreaterThan(0);
  });

  it("enables WAL and safety pragmas on a temporary file database", () => {
    fileDb = createTestFileDb();

    expect(fileDb.db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(fileDb.db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(fileDb.db.pragma("busy_timeout", { simple: true })).toBe(5000);
  });

  it("creates a server with defaults, a 21-character id, and JSON tags", () => {
    const db = createTestDb();
    const before = Date.now();
    const server = createServer(db, {
      name: "web",
      host: "example.test",
      username: "deploy",
      keyFile: "deploy_key",
    });
    const after = Date.now();

    expect(server.id).toHaveLength(21);
    expect(server).toMatchObject({
      name: "web",
      host: "example.test",
      port: 22,
      username: "deploy",
      keyFile: "deploy_key",
      hostKeyFingerprint: null,
      tags: "[]",
      osName: null,
      osVersion: null,
      dockerVersion: null,
      composeVersion: null,
      systemdAvailable: false,
      aptAvailable: false,
      status: "unknown",
      lastSeenAt: null,
      lastError: null,
      packagesCheckedAt: null,
      rebootRequired: false,
      lastCheckAt: null,
      lastAptCheckAt: null,
      lastSuccessfulCheckAt: null,
    });
    expect(server.createdAt).toBeGreaterThanOrEqual(before);
    expect(server.createdAt).toBeLessThanOrEqual(after);
    expect(server.updatedAt).toBe(server.createdAt);
  });

  it("supports discovery payloads on create", () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "discovered",
      host: "198.51.100.4",
      port: 2222,
      username: "admin",
      keyFile: "admin_key",
      tags: ["eu", "prod"],
      osName: "Debian GNU/Linux",
      osVersion: "12",
      dockerVersion: "27.0.0",
      composeVersion: "2.29.0",
      systemdAvailable: true,
      aptAvailable: true,
    });

    expect(server.tags).toBe(JSON.stringify(["eu", "prod"]));
    expect(server.port).toBe(2222);
    expect(server.systemdAvailable).toBe(true);
    expect(server.aptAvailable).toBe(true);
  });

  it("enforces UNIQUE(host, port, username) only for the whole tuple", () => {
    const db = createTestDb();
    createServer(db, { name: "one", host: "192.0.2.1", username: "root", keyFile: "key" });

    expect(() =>
      createServer(db, { name: "same", host: "192.0.2.1", username: "root", keyFile: "key" }),
    ).toThrow();
    expect(() =>
      createServer(db, {
        name: "other-user",
        host: "192.0.2.1",
        username: "deploy",
        keyFile: "key",
      }),
    ).not.toThrow();
    expect(() =>
      createServer(db, {
        name: "other-port",
        host: "192.0.2.1",
        port: 2222,
        username: "root",
        keyFile: "key",
      }),
    ).not.toThrow();
  });

  it("lists servers and reads a missing server as undefined", () => {
    const db = createTestDb();
    const first = createServer(db, {
      name: "a",
      host: "192.0.2.2",
      username: "root",
      keyFile: "key",
    });
    const second = createServer(db, {
      name: "b",
      host: "192.0.2.3",
      username: "root",
      keyFile: "key",
    });

    expect(listServers(db).map((server) => server.id)).toEqual([first.id, second.id]);
    expect(getServer(db, nanoid())).toBeUndefined();
  });

  it("updates editable fields, encodes tags, and bumps updatedAt", () => {
    const db = createTestDb();
    const server = createServer(db, BASE_INPUT);

    const updated = updateServer(db, server.id, {
      name: "renamed",
      port: 2200,
      tags: ["prod", "eu"],
      systemdAvailable: true,
      lastError: null,
    });

    expect(updated).toMatchObject({
      id: server.id,
      name: "renamed",
      port: 2200,
      tags: '["prod","eu"]',
      systemdAvailable: true,
      host: "192.0.2.10",
    });
    expect(updated.updatedAt).toBeGreaterThanOrEqual(server.updatedAt);
  });

  it("throws NOT_FOUND when updating a missing server", () => {
    const db = createTestDb();
    const missing = nanoid();

    expect(() => updateServer(db, missing, { name: "x" })).toThrow(/not found/i);
    expect(() => setServerFingerprint(db, missing, "SHA256:new")).toThrow(/not found/i);
    expect(() => updateServerDiscovery(db, missing, { osName: "x" })).toThrow(/not found/i);
    expect(() => updateServerStatus(db, missing, { status: "online" })).toThrow(/not found/i);
    expect(() => setServerCheckTimes(db, missing, { lastCheckAt: 1 })).toThrow(/not found/i);
  });

  it("sets and clears the confirmed host-key fingerprint", () => {
    const db = createTestDb();
    const server = createServer(db, BASE_INPUT);

    expect(setServerFingerprint(db, server.id, "SHA256:new").hostKeyFingerprint).toBe("SHA256:new");
    expect(setServerFingerprint(db, server.id, null).hostKeyFingerprint).toBeNull();
  });

  it("updates discovery metadata without touching security state", () => {
    const db = createTestDb();
    const server = createServer(db, BASE_INPUT);

    const updated = updateServerDiscovery(db, server.id, {
      osName: "Ubuntu",
      osVersion: "24.04",
      dockerVersion: "27.1.1",
      composeVersion: "2.30.0",
      systemdAvailable: true,
      aptAvailable: true,
    });

    expect(updated).toMatchObject({
      hostKeyFingerprint: "SHA256:abc",
      osName: "Ubuntu",
      osVersion: "24.04",
      dockerVersion: "27.1.1",
      composeVersion: "2.30.0",
      systemdAvailable: true,
      aptAvailable: true,
    });
  });

  it("tracks connection status, last seen time, and clears stale errors on success", () => {
    const db = createTestDb();
    const server = createServer(db, BASE_INPUT);

    const offline = updateServerStatus(db, server.id, {
      status: "offline",
      lastSeenAt: 1234,
      lastError: "connect ECONNREFUSED",
    });
    expect(offline).toMatchObject({
      status: "offline",
      lastSeenAt: 1234,
      lastError: "connect ECONNREFUSED",
    });

    const before = Date.now();
    const online = updateServerStatus(db, server.id, { status: "online" });
    expect(online.status).toBe("online");
    expect(online.lastError).toBeNull();
    expect(online.lastSeenAt).toBeGreaterThanOrEqual(before);

    const unknown = updateServerStatus(db, server.id, {
      status: "unknown",
      lastSeenAt: null,
      lastError: "timed out",
    });
    expect(unknown).toMatchObject({ status: "unknown", lastSeenAt: null, lastError: "timed out" });
  });

  it("tracks attempt timestamps separately from successful-check timestamps", () => {
    const db = createTestDb();
    const server = createServer(db, BASE_INPUT);

    const first = setServerCheckTimes(db, server.id, {
      lastCheckAt: 1000,
      lastSuccessfulCheckAt: 900,
    });
    expect(first).toMatchObject({
      lastCheckAt: 1000,
      lastSuccessfulCheckAt: 900,
      lastAptCheckAt: null,
    });

    const failedAttempt = setServerCheckTimes(db, server.id, {
      lastCheckAt: 2000,
    });
    expect(failedAttempt).toMatchObject({
      lastCheckAt: 2000,
      lastAptCheckAt: null,
      lastSuccessfulCheckAt: 900,
    });

    const aptAttempt = setServerCheckTimes(db, server.id, { lastAptCheckAt: 2500 });
    expect(aptAttempt).toMatchObject({
      lastCheckAt: 2000,
      lastAptCheckAt: 2500,
      lastSuccessfulCheckAt: 900,
    });
  });

  it("uses the supplied clock for the check-time metadata update", () => {
    const db = createTestDb();
    const server = createServer(db, BASE_INPUT);

    const stamped = setServerCheckTimes(db, server.id, { lastCheckAt: 1_000 }, 12_345_678);

    expect(stamped.updatedAt).toBe(12_345_678);
    expect(stamped.lastCheckAt).toBe(1_000);
  });

  it("cascades server deletion through services, jobs, logs, and package updates", () => {
    const db = createTestDb();
    const server = createServer(db, BASE_INPUT);
    const now = Date.now();
    const serviceId = nanoid();
    const jobId = nanoid();

    db.insert(services)
      .values({
        id: serviceId,
        serverId: server.id,
        type: "compose",
        name: "app",
        identifier: "app",
        createdAt: now,
        updatedAt: now,
      })
      .run();
    db.insert(jobs)
      .values({
        id: jobId,
        kind: "check",
        serverId: server.id,
        serviceId,
        status: "queued",
        createdAt: now,
      })
      .run();
    db.insert(jobLogs)
      .values({ jobId, seq: 1, stream: "system", chunk: "started", createdAt: now })
      .run();
    db.insert(packageUpdates)
      .values({
        serverId: server.id,
        package: "openssl",
        currentVersion: "1.0",
        newVersion: "1.1",
        checkedAt: now,
      })
      .run();

    expect(deleteServer(db, server.id)).toBe(true);
    expect(getServer(db, server.id)).toBeUndefined();
    expect(db.select().from(services).all()).toHaveLength(0);
    expect(db.select().from(jobs).all()).toHaveLength(0);
    expect(db.select().from(jobLogs).all()).toHaveLength(0);
    expect(db.select().from(packageUpdates).all()).toHaveLength(0);
    expect(deleteServer(db, server.id)).toBe(false);
  });

  it("keeps jobs when their service is deleted by setting serviceId to NULL", () => {
    const db = createTestDb();
    const server = createServer(db, BASE_INPUT);
    const now = Date.now();
    const serviceId = nanoid();
    const jobId = nanoid();

    db.insert(services)
      .values({
        id: serviceId,
        serverId: server.id,
        type: "systemd",
        name: "unit",
        identifier: "unit.service",
        createdAt: now,
        updatedAt: now,
      })
      .run();
    db.insert(jobs)
      .values({
        id: jobId,
        kind: "apply",
        serverId: server.id,
        serviceId,
        status: "succeeded",
        createdAt: now,
      })
      .run();

    db.delete(services).where(eq(services.id, serviceId)).run();

    const job = db.select().from(jobs).where(eq(jobs.id, jobId)).get();
    expect(job?.id).toBe(jobId);
    expect(job?.serviceId).toBeNull();
  });
});
