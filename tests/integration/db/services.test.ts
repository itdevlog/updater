import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db";
import {
  deleteServiceIfNotEnabled,
  getService,
  getServiceRow,
  listEnabledServices,
  listServicesByServer,
  markMissingServices,
  setServiceState,
  updateServiceCheck,
  updateServiceConfig,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import {
  deleteServiceChecksBefore,
  insertServiceCheck,
  listServiceChecks,
} from "@/lib/db/repositories/checks";
import { createServer } from "@/lib/db/repositories/servers";
import { serviceChecks, services } from "@/lib/db/schema";
import { parseServiceConfig, type ComposeConfig } from "@/lib/domain/service-config";
import type { Service, ServiceCandidate } from "@/lib/domain/service";
import type { CheckResult } from "@/lib/domain/types";
import { createTestDb } from "../../helpers/db";

const compose: ServiceCandidate = {
  type: "compose",
  name: "demo",
  identifier: "demo",
  path: "/srv/demo",
  config: {
    projectName: "demo",
    configFiles: ["/srv/demo/compose.yml"],
    workdir: "/srv/demo",
    buildServices: ["api"],
  },
};

const git: ServiceCandidate = {
  type: "git",
  name: "repo",
  identifier: "/srv/repo",
  path: "/srv/repo",
  config: {
    repoPath: "/srv/repo",
    branch: "main",
    remote: "origin",
    buildCommand: "npm run build",
    restartCommand: "systemctl restart repo.service",
    restartKind: "systemd",
    systemdUnit: "repo.service",
    composeProject: null,
  },
};

function result(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    status: "ok",
    currentVersion: "1.0.0",
    availableVersion: "1.1.0",
    updateAvailable: false,
    details: { source: "test" },
    ...overrides,
  };
}

function composeConfig(service: Service): ComposeConfig {
  if (service.type !== "compose") {
    throw new Error(`Expected compose service, got ${service.type}`);
  }

  return service.config;
}

describe("service repository", () => {
  const databases: Database[] = [];

  afterEach(() => {
    for (const db of databases.splice(0)) {
      db.$client.close();
    }
  });

  function database() {
    const db = createTestDb();
    databases.push(db);
    return db;
  }

  function setup() {
    const db = database();
    const server = createServer(db, {
      name: "vps-1",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
    });

    return { db, server };
  }

  it("runs the brief upsert, config ownership, and missing restoration flow", () => {
    const db = database();
    const server = createServer(db, {
      name: "vps-1",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
    });

    const first = upsertDiscoveredService(db, server.id, compose, 1000);
    expect(first.created).toBe(true);
    expect(first.service).toMatchObject({
      type: "compose",
      name: "demo",
      identifier: "demo",
      path: "/srv/demo",
      state: "discovered",
      previousState: null,
      status: "unknown",
      createdAt: 1000,
      updatedAt: 1000,
    });
    expect(composeConfig(first.service).buildServices).toEqual(["api"]);

    updateServiceConfig(db, first.service.id, {
      ...compose.config,
      buildServices: ["api", "worker"],
    });
    setServiceState(db, first.service.id, "enabled");

    const again = upsertDiscoveredService(db, server.id, { ...compose, path: "/srv/demo-2" }, 2000);
    expect(again.created).toBe(false);
    expect(again.service.path).toBe("/srv/demo-2");
    expect(composeConfig(again.service).buildServices).toEqual(["api", "worker"]);
    expect(again.service.name).toBe("demo");
    expect(again.service.state).toBe("enabled");

    expect(() => parseServiceConfig("compose", { workdir: "relative" })).toThrow(/CONFIG_INVALID/);

    markMissingServices(db, server.id, { compose: new Set(["demo"]) }, 3000);
    expect(getService(db, first.service.id).state).toBe("enabled");

    const disappeared = upsertDiscoveredService(db, server.id, compose, 4000).service;
    setServiceState(db, disappeared.id, "enabled");
    markMissingServices(db, server.id, { compose: new Set() }, 5000);
    expect(getService(db, disappeared.id).previousState).toBe("enabled");
    expect(getService(db, disappeared.id).state).toBe("missing");

    const restored = upsertDiscoveredService(db, server.id, compose, 6000).service;
    expect(restored.state).toBe("enabled");
    expect(restored.previousState).toBeNull();
  });

  it("creates a discovered service with defaults and a round-tripped config", () => {
    const { db, server } = setup();

    const { service, created } = upsertDiscoveredService(db, server.id, compose, 1234);

    expect(created).toBe(true);
    expect(service.id).toHaveLength(21);
    expect(service.serverId).toBe(server.id);
    expect(service.config).toEqual(compose.config);
    expect(service.lastCheckedAt).toBeNull();
    expect(service.lastAppliedAt).toBeNull();
    expect(service.lastError).toBeNull();
    expect(service.updateAvailable).toBe(false);
    expect(service.currentVersion).toBeNull();
    expect(service.availableVersion).toBeNull();
  });

  it("refreshes path and proposed config only while a service is discovered", () => {
    const { db, server } = setup();
    upsertDiscoveredService(db, server.id, compose, 1000);

    const updated = upsertDiscoveredService(
      db,
      server.id,
      {
        ...compose,
        name: "discovery-name",
        config: { ...compose.config, projectName: "renamed", buildServices: ["worker"] },
      },
      2000,
    ).service;

    expect(updated.name).toBe("demo");
    expect(composeConfig(updated).projectName).toBe("renamed");
    expect(composeConfig(updated).buildServices).toEqual(["worker"]);
    expect(updated.updatedAt).toBe(2000);
  });

  it("preserves userManaged name and config for enabled, disabled, and ignored services", () => {
    const { db, server } = setup();

    for (const state of ["enabled", "disabled", "ignored"] as const) {
      const created = upsertDiscoveredService(
        db,
        server.id,
        { ...compose, identifier: state, path: `/srv/${state}` },
        1000,
      ).service;
      updateServiceConfig(db, created.id, { ...compose.config, buildServices: ["custom"] });
      setServiceState(db, created.id, state);

      const updated = upsertDiscoveredService(
        db,
        server.id,
        {
          ...compose,
          identifier: state,
          name: "new-name",
          path: `/srv/${state}-moved`,
          config: { ...compose.config, buildServices: ["replacement"] },
        },
        2000,
      ).service;

      expect(updated.name).toBe("demo");
      expect(composeConfig(updated).buildServices).toEqual(["custom"]);
      expect(updated.path).toBe(`/srv/${state}-moved`);
      expect(updated.state).toBe(state);
    }
  });

  it("restores each previous state and only replaces config for discovered", () => {
    const { db, server } = setup();

    for (const previous of ["enabled", "disabled", "discovered"] as const) {
      const created = upsertDiscoveredService(
        db,
        server.id,
        { ...compose, identifier: previous, path: `/srv/${previous}` },
        1000,
      ).service;
      updateServiceConfig(db, created.id, { ...compose.config, buildServices: ["custom"] });
      setServiceState(db, created.id, previous);
      markMissingServices(db, server.id, { compose: new Set() }, 2000);

      const restored = upsertDiscoveredService(
        db,
        server.id,
        {
          ...compose,
          identifier: previous,
          path: `/srv/${previous}-fresh`,
          config: { ...compose.config, buildServices: ["fresh"] },
        },
        3000,
      ).service;

      expect(restored.state).toBe(previous);
      expect(restored.previousState).toBeNull();
      expect(restored.path).toBe(`/srv/${previous}-fresh`);
      expect(composeConfig(restored).buildServices).toEqual(
        previous === "discovered" ? ["fresh"] : ["custom"],
      );
    }
  });

  it("rejects a manual ignored-to-missing transition and preserves ignored config", () => {
    const { db, server } = setup();
    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;
    updateServiceConfig(db, created.id, { ...compose.config, buildServices: ["custom"] });
    setServiceState(db, created.id, "ignored");

    expect(() => setServiceState(db, created.id, "missing")).toThrow(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );

    const stillIgnored = getService(db, created.id);
    expect(stillIgnored.state).toBe("ignored");
    expect(stillIgnored.previousState).toBeNull();
    expect(composeConfig(stillIgnored).buildServices).toEqual(["custom"]);

    const rediscovered = upsertDiscoveredService(
      db,
      server.id,
      {
        ...compose,
        path: "/srv/demo-moved",
        config: { ...compose.config, buildServices: ["replacement"] },
      },
      2000,
    ).service;

    expect(rediscovered.state).toBe("ignored");
    expect(rediscovered.previousState).toBeNull();
    expect(rediscovered.path).toBe("/srv/demo-moved");
    expect(composeConfig(rediscovered).buildServices).toEqual(["custom"]);
  });

  it("restores an out-of-contract ignored previousState without replacing config", () => {
    const { db, server } = setup();
    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;
    updateServiceConfig(db, created.id, { ...compose.config, buildServices: ["custom"] });
    // Simulate legacy/corrupt data written before ignored→missing was prevented.
    db.update(services)
      .set({ state: "missing", previousState: "ignored" })
      .where(eq(services.id, created.id))
      .run();

    const restored = upsertDiscoveredService(
      db,
      server.id,
      {
        ...compose,
        path: "/srv/demo-moved",
        config: { ...compose.config, buildServices: ["replacement"] },
      },
      2000,
    ).service;

    expect(restored.state).toBe("ignored");
    expect(restored.previousState).toBeNull();
    expect(restored.path).toBe("/srv/demo-moved");
    expect(composeConfig(restored).buildServices).toEqual(["custom"]);
  });

  it("restores missing rows without previousState to discovered", () => {
    const { db, server } = setup();

    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;
    // Simulate a row written by an older version without previousState.
    db.update(services)
      .set({ state: "missing", previousState: null, config: JSON.stringify(compose.config) })
      .where(eq(services.id, created.id))
      .run();

    const restored = upsertDiscoveredService(
      db,
      server.id,
      { ...compose, config: { ...compose.config, buildServices: ["fresh"] } },
      2000,
    ).service;

    expect(restored.state).toBe("discovered");
    expect(restored.previousState).toBeNull();
    expect(composeConfig(restored).buildServices).toEqual(["fresh"]);
  });

  it("marks only authoritatively covered types and never touches ignored services", () => {
    const { db, server } = setup();

    const enabled = upsertDiscoveredService(db, server.id, compose, 1000).service;
    setServiceState(db, enabled.id, "enabled");
    const disabled = upsertDiscoveredService(
      db,
      server.id,
      { ...compose, identifier: "disabled" },
      1000,
    ).service;
    setServiceState(db, disabled.id, "disabled");
    const ignored = upsertDiscoveredService(
      db,
      server.id,
      { ...compose, identifier: "ignored" },
      1000,
    ).service;
    setServiceState(db, ignored.id, "ignored");
    const otherType = upsertDiscoveredService(db, server.id, git, 1000).service;

    // No Compose coverage at all: nothing changes even though the other type is seen.
    expect(markMissingServices(db, server.id, {}, 2000)).toBe(0);
    expect(getService(db, enabled.id).state).toBe("enabled");

    // Compose coverage sees only "demo": disabled and ignored are candidates, ignored is skipped.
    expect(markMissingServices(db, server.id, { compose: new Set(["demo"]) }, 3000)).toBe(1);
    expect(getService(db, enabled.id).state).toBe("enabled");
    expect(getService(db, disabled.id).state).toBe("missing");
    expect(getService(db, disabled.id).previousState).toBe("disabled");
    expect(getService(db, ignored.id).state).toBe("ignored");
    expect(getService(db, ignored.id).previousState).toBeNull();
    expect(getService(db, otherType.id).state).toBe("discovered");

    // A second authoritative empty scan does not rewrite previousState and is idempotent.
    expect(markMissingServices(db, server.id, { compose: new Set() }, 4000)).toBe(1);
    expect(getService(db, enabled.id).state).toBe("missing");
    expect(getService(db, enabled.id).previousState).toBe("enabled");
    expect(getService(db, disabled.id).previousState).toBe("disabled");
    expect(getService(db, disabled.id).updatedAt).toBe(3000);
    expect(getService(db, otherType.id).state).toBe("discovered");
    expect(markMissingServices(db, server.id, { compose: new Set() }, 5000)).toBe(0);
    expect(getService(db, enabled.id).previousState).toBe("enabled");
    expect(getService(db, enabled.id).updatedAt).toBe(4000);
  });

  it("marks missing services of only the covered type", () => {
    const { db, server } = setup();
    const composeService = upsertDiscoveredService(db, server.id, compose, 1000).service;
    const gitService = upsertDiscoveredService(db, server.id, git, 1000).service;

    expect(markMissingServices(db, server.id, { git: new Set() }, 2000)).toBe(1);

    expect(getService(db, composeService.id).state).toBe("discovered");
    expect(getService(db, gitService.id).state).toBe("missing");
    expect(
      markMissingServices(db, server.id, { compose: new Set([compose.identifier]) }, 3000),
    ).toBe(0);
  });

  it("validates candidates and config updates before persisting", () => {
    const { db, server } = setup();

    expect(() =>
      upsertDiscoveredService(db, server.id, { ...compose, path: "relative" }, 1000),
    ).toThrow(/CONFIG_INVALID/);
    expect(() =>
      upsertDiscoveredService(
        db,
        server.id,
        {
          ...compose,
          config: { ...compose.config, workdir: "relative" },
        },
        1000,
      ),
    ).toThrow(/CONFIG_INVALID/);

    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;
    expect(() =>
      updateServiceConfig(db, created.id, { ...compose.config, workdir: "/srv/../etc" }),
    ).toThrow(/CONFIG_INVALID/);
    expect(getService(db, created.id).config).toEqual(compose.config);
  });

  it("reads, filters, and hydrates services", () => {
    const { db, server } = setup();
    const composeService = upsertDiscoveredService(db, server.id, compose, 1000).service;
    const gitService = upsertDiscoveredService(db, server.id, git, 1000).service;
    setServiceState(db, gitService.id, "enabled");

    expect(getServiceRow(db, nanoid())).toBeUndefined();
    expect(() => getService(db, nanoid())).toThrow(expect.objectContaining({ code: "NOT_FOUND" }));

    expect(
      listServicesByServer(db, server.id)
        .map((service) => service.id)
        .sort(),
    ).toEqual([composeService.id, gitService.id].sort());
    expect(listServicesByServer(db, server.id, { state: "enabled" }).map((s) => s.id)).toEqual([
      gitService.id,
    ]);
    expect(listServicesByServer(db, server.id, { type: "compose" }).map((s) => s.id)).toEqual([
      composeService.id,
    ]);
    expect(listServicesByServer(db, server.id, { state: ["enabled", "discovered"] })).toHaveLength(
      2,
    );
    expect(listServicesByServer(db, server.id, { state: [] })).toEqual([]);
    expect(listEnabledServices(db, server.id).map((service) => service.id)).toEqual([
      gitService.id,
    ]);
    expect(listEnabledServices(db, nanoid())).toEqual([]);
  });

  it("updates config and state with validation and NOT_FOUND errors", () => {
    const { db, server } = setup();
    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;

    const updated = updateServiceConfig(db, created.id, {
      ...compose.config,
      buildServices: ["api", "worker"],
    });
    expect(composeConfig(updated).buildServices).toEqual(["api", "worker"]);
    expect(updated.updatedAt).toBeGreaterThanOrEqual(created.updatedAt);
    expect(updated.name).toBe("demo");

    expect(setServiceState(db, created.id, "enabled").state).toBe("enabled");
    expect(setServiceState(db, created.id, "disabled").state).toBe("disabled");
    expect(() => setServiceState(db, created.id, "bogus" as never)).toThrow(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
    expect(() => updateServiceConfig(db, nanoid(), compose.config)).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
    expect(() => setServiceState(db, nanoid(), "enabled")).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });

  it("clears previousState when a missing service is moved back manually", () => {
    const { db, server } = setup();
    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;
    setServiceState(db, created.id, "enabled");
    markMissingServices(db, server.id, { compose: new Set() }, 2000);
    expect(getService(db, created.id).previousState).toBe("enabled");

    expect(setServiceState(db, created.id, "enabled").previousState).toBeNull();
  });

  it("deletes services unless they are enabled", () => {
    const { db, server } = setup();
    const enabled = upsertDiscoveredService(db, server.id, compose, 1000).service;
    setServiceState(db, enabled.id, "enabled");
    const discovered = upsertDiscoveredService(
      db,
      server.id,
      { ...compose, identifier: "second" },
      1000,
    ).service;
    const missing = upsertDiscoveredService(
      db,
      server.id,
      { ...compose, identifier: "third" },
      1000,
    ).service;
    markMissingServices(db, server.id, { compose: new Set(["demo", "second"]) }, 2000);

    expect(() => deleteServiceIfNotEnabled(db, enabled.id)).toThrow(
      expect.objectContaining({ code: "SERVICE_ENABLED" }),
    );
    expect(deleteServiceIfNotEnabled(db, discovered.id)).toBe(true);
    expect(deleteServiceIfNotEnabled(db, missing.id)).toBe(true);
    expect(deleteServiceIfNotEnabled(db, nanoid())).toBe(false);
    expect(getServiceRow(db, discovered.id)).toBeUndefined();
    expect(getServiceRow(db, missing.id)).toBeUndefined();
  });

  it("updates the service and inserts a check in one call", () => {
    const { db, server } = setup();
    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;
    setServiceState(db, created.id, "enabled");
    const before = getServiceRow(db, created.id);
    if (before === undefined) throw new Error("missing row");

    const updated = updateServiceCheck(
      db,
      created.id,
      result({
        status: "update_available",
        currentVersion: "1.0.0",
        availableVersion: "1.1.0",
        updateAvailable: true,
        details: { commits: 2 },
      }),
      5000,
    );

    expect(updated).toMatchObject({
      status: "update_available",
      currentVersion: "1.0.0",
      availableVersion: "1.1.0",
      updateAvailable: true,
      lastCheckedAt: 5000,
      lastError: null,
      updatedAt: before.updatedAt,
    });
    const checks = listServiceChecks(db, created.id);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({
      serviceId: created.id,
      checkedAt: 5000,
      status: "update_available",
      currentVersion: "1.0.0",
      availableVersion: "1.1.0",
    });
    expect(JSON.parse(checks[0]!.details)).toEqual({ commits: 2 });

    updateServiceCheck(
      db,
      created.id,
      result({ status: "error", updateAvailable: false, errorMessage: "ssh failed" }),
      6000,
    );
    expect(getServiceRow(db, created.id)).toMatchObject({
      status: "error",
      updateAvailable: false,
      lastCheckedAt: 6000,
      lastError: "ssh failed",
      updatedAt: before.updatedAt,
    });

    updateServiceCheck(db, created.id, result({ status: "ok" }), 7000);
    expect(getServiceRow(db, created.id)?.lastError).toBeNull();
    expect(listServiceChecks(db, created.id).map((check) => check.checkedAt)).toEqual([
      7000, 6000, 5000,
    ]);
    expect(listServiceChecks(db, created.id, 2)).toHaveLength(2);
  });

  it("does not partially update a service when the check cannot be serialized", () => {
    const { db, server } = setup();
    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;
    const before = getServiceRow(db, created.id);
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    expect(() =>
      updateServiceCheck(
        db,
        created.id,
        result({ details: circular, status: "error", errorMessage: "boom" }),
        5000,
      ),
    ).toThrow();

    expect(getServiceRow(db, created.id)).toEqual(before);
    expect(db.select().from(serviceChecks).all()).toHaveLength(0);
  });

  it("rejects an invalid check status before writing service or history", () => {
    const { db, server } = setup();
    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;
    const before = getServiceRow(db, created.id);
    if (before === undefined) throw new Error("missing row");

    expect(() =>
      updateServiceCheck(db, created.id, result({ status: "bogus" as never }), 5000),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));

    expect(getServiceRow(db, created.id)).toEqual(before);
    expect(db.select().from(serviceChecks).all()).toHaveLength(0);
  });

  it("rolls back both writes when post-write hydration fails", () => {
    const { db, server } = setup();
    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;
    // Simulate a pre-existing corrupt config that hydration will reject.
    db.update(services).set({ config: "{not-json" }).where(eq(services.id, created.id)).run();
    const before = getServiceRow(db, created.id);
    if (before === undefined) throw new Error("missing row");

    expect(() => updateServiceCheck(db, created.id, result({ status: "ok" }), 5000)).toThrow(
      expect.objectContaining({ code: "CONFIG_INVALID" }),
    );

    expect(getServiceRow(db, created.id)).toEqual(before);
    expect(db.select().from(serviceChecks).all()).toHaveLength(0);
  });

  it("throws NOT_FOUND when checking a missing service", () => {
    const db = database();
    expect(() => updateServiceCheck(db, nanoid(), result(), 1000)).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });

  it("inserts, lists, and deletes check history directly", () => {
    const { db, server } = setup();
    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;

    const first = insertServiceCheck(db, created.id, result({ status: "unknown" }), 1000);
    insertServiceCheck(db, created.id, result({ status: "ok", details: { branch: "main" } }), 2000);

    expect(first).toMatchObject({
      serviceId: created.id,
      checkedAt: 1000,
      status: "unknown",
      currentVersion: "1.0.0",
      availableVersion: "1.1.0",
    });
    expect(first.id).toHaveLength(21);
    expect(JSON.parse(first.details)).toEqual({ source: "test" });
    expect(listServiceChecks(db, created.id).map((check) => check.checkedAt)).toEqual([2000, 1000]);
    expect(deleteServiceChecksBefore(db, 1500)).toBe(1);
    expect(listServiceChecks(db, created.id).map((check) => check.checkedAt)).toEqual([2000]);
    expect(deleteServiceChecksBefore(db, 2500)).toBe(1);
    expect(listServiceChecks(db, created.id)).toEqual([]);
  });

  it("rejects an invalid direct check status without inserting history", () => {
    const { db, server } = setup();
    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;

    expect(() =>
      insertServiceCheck(db, created.id, result({ status: "bogus" as never }), 1000),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));

    expect(db.select().from(serviceChecks).all()).toHaveLength(0);
  });

  it("cascades checks when the service is deleted", () => {
    const { db, server } = setup();
    const created = upsertDiscoveredService(db, server.id, compose, 1000).service;
    insertServiceCheck(db, created.id, result(), 1000);

    expect(deleteServiceIfNotEnabled(db, created.id)).toBe(true);
    expect(db.select().from(serviceChecks).all()).toEqual([]);
  });
});
