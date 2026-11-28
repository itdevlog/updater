import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => state.db,
  };
});

import { GET } from "@/app/api/servers/[id]/services/route";
import type { Database } from "@/lib/db/client";
import { createServer } from "@/lib/db/repositories/servers";
import { setServiceState, upsertDiscoveredService } from "@/lib/db/repositories/services";
import { createTestDb } from "../../helpers/db";

const valid = {
  name: "alpha",
  host: "192.0.2.50",
  username: "root",
  keyFile: "id_ed25519",
  hostKeyFingerprint: "SHA256:abc",
};

function context(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

function db(): Database {
  return state.db as Database;
}

function addService(serverId: string, name: string): string {
  return upsertDiscoveredService(
    db(),
    serverId,
    {
      type: "systemd",
      name,
      identifier: name,
      path: null,
      config: { unit: name, repoPath: null, updateCommand: null },
    },
    1_000,
  ).service.id;
}

beforeEach(() => {
  state.db = createTestDb();
});

describe("GET /api/servers/[id]/services", () => {
  it("returns every service for the server by default", async () => {
    const server = createServer(db(), valid);
    const enabled = addService(server.id, "a.service");
    setServiceState(db(), enabled, "enabled");
    addService(server.id, "b.service");

    const response = await GET(
      new Request(`http://updater.local/api/servers/${server.id}/services`),
      context(server.id),
    );
    const body = (await response.json()) as { services: Array<{ name: string; state: string }> };

    expect(response.status).toBe(200);
    expect(body.services.map((service) => service.name)).toEqual(["a.service", "b.service"]);
  });

  it("filters by one or several states and excludes other servers", async () => {
    const server = createServer(db(), { ...valid, host: "192.0.2.51" });
    const other = createServer(db(), { ...valid, name: "beta", host: "192.0.2.52" });
    const enabled = addService(server.id, "a.service");
    setServiceState(db(), enabled, "enabled");
    addService(server.id, "b.service");
    addService(other.id, "foreign.service");

    const enabledOnly = await GET(
      new Request(`http://updater.local/api/servers/${server.id}/services?state=enabled`),
      context(server.id),
    );
    const enabledBody = (await enabledOnly.json()) as { services: Array<{ name: string }> };
    expect(enabledBody.services.map((service) => service.name)).toEqual(["a.service"]);

    const multiple = await GET(
      new Request(
        `http://updater.local/api/servers/${server.id}/services?state=enabled,discovered`,
      ),
      context(server.id),
    );
    const multipleBody = (await multiple.json()) as { services: Array<{ name: string }> };
    expect(multipleBody.services.map((service) => service.name)).toEqual([
      "a.service",
      "b.service",
    ]);
  });

  it("rejects unknown states and unknown servers", async () => {
    const server = createServer(db(), { ...valid, host: "192.0.2.53" });

    const invalid = await GET(
      new Request(`http://updater.local/api/servers/${server.id}/services?state=bogus`),
      context(server.id),
    );
    expect(invalid.status).toBe(400);

    const missing = await GET(
      new Request("http://updater.local/api/servers/missing/services"),
      context("missing"),
    );
    expect(missing.status).toBe(404);
  });
});
