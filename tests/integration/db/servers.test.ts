import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { jobs, services } from "@/lib/db/schema";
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
import { checkHealth } from "@/lib/health";

import { createTestDb } from "../../helpers/db";

const input = {
  name: "vps-1",
  host: "192.0.2.10",
  username: "root",
  keyFile: "id_ed25519",
  hostKeyFingerprint: "SHA256:abc",
  tags: ["prod"],
};

describe("servers repository", () => {
  it("creates a server with spec defaults and reads it back", () => {
    const db = createTestDb();

    const server = createServer(db, input);

    expect(server.id).toMatch(/^[A-Za-z0-9_-]{21}$/);
    expect(server.name).toBe("vps-1");
    expect(server.port).toBe(22);
    expect(server.tags).toEqual(["prod"]);
    expect(server.hostKeyFingerprint).toBe("SHA256:abc");
    expect(server.status).toBe("unknown");
    expect(server.systemdAvailable).toBe(false);
    expect(server.aptAvailable).toBe(false);
    expect(server.rebootRequired).toBe(false);
    expect(server.lastSeenAt).toBeNull();
    expect(server.lastError).toBeNull();
    expect(server.packagesCheckedAt).toBeNull();
    expect(server.lastCheckAt).toBeNull();
    expect(server.lastAptCheckAt).toBeNull();
    expect(server.createdAt).toBeGreaterThan(0);
    expect(getServer(db, server.id)?.name).toBe("vps-1");
    expect(listServers(db)).toHaveLength(1);
  });

  it("defaults tags to an empty array", () => {
    const db = createTestDb();

    const server = createServer(db, {
      name: "no-tags",
      host: "192.0.2.11",
      username: "deploy",
      keyFile: "id_ed25519",
      hostKeyFingerprint: null,
    });

    expect(server.tags).toEqual([]);
    expect(server.port).toBe(22);
  });

  it("rejects a duplicate host/port/username", () => {
    const db = createTestDb();
    createServer(db, input);

    expect(() => createServer(db, input)).toThrow();
  });

  it("updates discovery, status, fingerprint and check times", () => {
    const db = createTestDb();
    const server = createServer(db, input);

    updateServerDiscovery(db, server.id, {
      osName: "Debian GNU/Linux",
      osVersion: "12",
      dockerVersion: "27.0.0",
      composeVersion: "2.29.0",
      systemdAvailable: true,
      aptAvailable: true,
    });
    const discovered = getServer(db, server.id);
    expect(discovered?.osName).toBe("Debian GNU/Linux");
    expect(discovered?.systemdAvailable).toBe(true);
    expect(discovered?.aptAvailable).toBe(true);

    setServerFingerprint(db, server.id, "SHA256:def");
    expect(getServer(db, server.id)?.hostKeyFingerprint).toBe("SHA256:def");

    updateServerStatus(db, server.id, {
      status: "offline",
      lastSeenAt: 1_700_000_000_000,
      lastError: "SSH_CONNECT_FAILED",
    });
    const offline = getServer(db, server.id);
    expect(offline?.status).toBe("offline");
    expect(offline?.lastSeenAt).toBe(1_700_000_000_000);
    expect(offline?.lastError).toBe("SSH_CONNECT_FAILED");

    updateServerStatus(db, server.id, {
      status: "online",
      lastSeenAt: 1_700_000_001_000,
      lastError: null,
    });
    expect(getServer(db, server.id)?.lastError).toBeNull();

    setServerCheckTimes(db, server.id, { lastCheckAt: 1_700_000_002_000 });
    expect(getServer(db, server.id)?.lastCheckAt).toBe(1_700_000_002_000);
    expect(getServer(db, server.id)?.lastAptCheckAt).toBeNull();

    setServerCheckTimes(db, server.id, { lastAptCheckAt: 1_700_000_003_000 });
    expect(getServer(db, server.id)?.lastAptCheckAt).toBe(1_700_000_003_000);
    expect(getServer(db, server.id)?.lastCheckAt).toBe(1_700_000_002_000);
  });

  it("updates editable fields and deletes a server", () => {
    const db = createTestDb();
    const server = createServer(db, input);

    const updated = updateServer(db, server.id, {
      name: "renamed",
      port: 2222,
      tags: ["prod", "eu"],
    });
    expect(updated?.name).toBe("renamed");
    expect(updated?.port).toBe(2222);
    expect(updated?.tags).toEqual(["prod", "eu"]);

    expect(deleteServer(db, server.id)).toBe(true);
    expect(getServer(db, server.id)).toBeUndefined();
    expect(deleteServer(db, server.id)).toBe(false);
  });

  it("cascades server deletes and keeps jobs when their service is deleted", () => {
    const db = createTestDb();
    const server = createServer(db, input);

    const service = db
      .insert(services)
      .values({ serverId: server.id, type: "systemd", name: "demo", identifier: "demo.service" })
      .returning()
      .get();
    expect(service).toBeDefined();

    const job = db
      .insert(jobs)
      .values({ kind: "check", serverId: server.id, serviceId: service?.id })
      .returning()
      .get();
    expect(job?.serviceId).toBe(service?.id);

    db.delete(services).where(eq(services.id, service!.id)).run();
    expect(db.select().from(jobs).where(eq(jobs.id, job!.id)).get()?.serviceId).toBeNull();

    createServer(db, { ...input, host: "192.0.2.12" });
    expect(() => deleteServer(db, server.id)).not.toThrow();
    expect(db.select().from(services).where(eq(services.serverId, server.id)).all()).toEqual([]);
    expect(db.select().from(jobs).where(eq(jobs.serverId, server.id)).all()).toEqual([]);
  });

  it("reports healthy when the database responds", () => {
    const db = createTestDb();

    expect(checkHealth(db)).toEqual({ status: "ok" });
  });
});
