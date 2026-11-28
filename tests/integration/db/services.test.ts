import { describe, expect, it } from "vitest";

import { createServer } from "@/lib/db/repositories/servers";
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
import { UpdaterError } from "@/lib/errors";
import type { Service } from "@/lib/domain/service";
import type { ServiceCandidate } from "@/lib/domain/types";

import { createTestDb } from "../../helpers/db";

function createTestServer(db: ReturnType<typeof createTestDb>, index = 0) {
  return createServer(db, {
    name: `server-${index}`,
    host: `192.0.2.${index + 1}`,
    username: "root",
    keyFile: "id_ed25519",
  });
}

type ComposeCandidate = Extract<ServiceCandidate, { type: "compose" }>;

function composeCandidate(overrides: Partial<ComposeCandidate> = {}): ComposeCandidate {
  return {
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
    ...overrides,
  };
}

function errorCodeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error instanceof UpdaterError ? error.code : undefined;
  }
}

function composeConfigOf(service: Service) {
  if (service.type !== "compose") {
    throw new Error(`expected compose service, got ${service.type}`);
  }
  return service.config;
}

describe("services repository", () => {
  it("creates discovered services and preserves user edits on re-scan", () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const compose = composeCandidate();

    const first = upsertDiscoveredService(db, server.id, compose, 1000);
    expect(first.created).toBe(true);
    expect(first.service.state).toBe("discovered");
    expect(first.service.name).toBe("demo");
    expect(first.service.createdAt).toBe(1000);
    expect(first.service.updatedAt).toBe(1000);

    updateServiceConfig(db, first.service.id, {
      ...compose.config,
      buildServices: ["api", "worker"],
    });
    setServiceState(db, first.service.id, "enabled");

    const again = upsertDiscoveredService(db, server.id, { ...compose, path: "/srv/demo-2" }, 2000);

    expect(again.created).toBe(false);
    expect(again.service.path).toBe("/srv/demo-2");
    expect(composeConfigOf(again.service).buildServices).toEqual(["api", "worker"]);
    expect(again.service.state).toBe("enabled");
    expect(again.service.name).toBe("demo");
    expect(again.service.updatedAt).toBe(2000);
  });

  it("updates path and config for discovered services", () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const first = upsertDiscoveredService(db, server.id, composeCandidate(), 1000);

    const updated = upsertDiscoveredService(
      db,
      server.id,
      composeCandidate({
        path: "/srv/demo-new",
        config: {
          projectName: "demo-new",
          configFiles: ["/srv/demo-new/compose.yml"],
          workdir: "/srv/demo-new",
          buildServices: ["web"],
        },
      }),
      2000,
    );

    expect(updated.created).toBe(false);
    expect(updated.service.id).toBe(first.service.id);
    expect(updated.service.path).toBe("/srv/demo-new");
    expect(updated.service.config).toEqual({
      projectName: "demo-new",
      configFiles: ["/srv/demo-new/compose.yml"],
      workdir: "/srv/demo-new",
      buildServices: ["web"],
    });
  });

  it("returns missing services to discovered and refreshes their config", () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const first = upsertDiscoveredService(db, server.id, composeCandidate(), 1000);

    expect(markMissingServices(db, server.id, [], 2000)).toBe(1);
    expect(getService(db, first.service.id).state).toBe("missing");

    const again = upsertDiscoveredService(
      db,
      server.id,
      composeCandidate({
        config: {
          projectName: "demo",
          configFiles: ["/srv/demo/compose.yml"],
          workdir: "/srv/demo",
          buildServices: ["api", "worker"],
        },
      }),
      3000,
    );

    expect(again.created).toBe(false);
    expect(again.service.state).toBe("discovered");
    expect(composeConfigOf(again.service).buildServices).toEqual(["api", "worker"]);
  });

  it("updates only the path for enabled, disabled and ignored services", () => {
    for (const state of ["enabled", "disabled", "ignored"] as const) {
      const db = createTestDb();
      const server = createTestServer(db);
      const first = upsertDiscoveredService(db, server.id, composeCandidate(), 1000);

      updateServiceConfig(db, first.service.id, {
        ...composeCandidate().config,
        buildServices: ["api", "worker"],
      });
      setServiceState(db, first.service.id, state);

      const again = upsertDiscoveredService(
        db,
        server.id,
        composeCandidate({
          name: "renamed-by-scan",
          path: `/srv/${state}`,
          config: {
            projectName: "changed",
            configFiles: ["/srv/changed/compose.yml"],
            workdir: "/srv/changed",
            buildServices: [],
          },
        }),
        2000,
      );

      expect(again.created).toBe(false);
      expect(again.service.state).toBe(state);
      expect(again.service.path).toBe(`/srv/${state}`);
      expect(again.service.name).toBe("demo");
      expect(composeConfigOf(again.service).buildServices).toEqual(["api", "worker"]);
    }
  });

  it("marks only unseen non-ignored services as missing", () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const seen = upsertDiscoveredService(
      db,
      server.id,
      composeCandidate({ identifier: "seen" }),
      1000,
    );
    const discovered = upsertDiscoveredService(
      db,
      server.id,
      composeCandidate({ identifier: "discovered" }),
      1000,
    );
    const enabled = upsertDiscoveredService(
      db,
      server.id,
      composeCandidate({ identifier: "enabled" }),
      1000,
    );
    const disabled = upsertDiscoveredService(
      db,
      server.id,
      composeCandidate({ identifier: "disabled" }),
      1000,
    );
    const ignored = upsertDiscoveredService(
      db,
      server.id,
      composeCandidate({ identifier: "ignored" }),
      1000,
    );

    setServiceState(db, enabled.service.id, "enabled");
    setServiceState(db, disabled.service.id, "disabled");
    setServiceState(db, ignored.service.id, "ignored");

    const missingCount = markMissingServices(
      db,
      server.id,
      [{ type: "compose", identifier: "seen" }],
      5000,
    );

    expect(missingCount).toBe(3);
    expect(getService(db, seen.service.id).state).toBe("discovered");
    expect(getService(db, discovered.service.id).state).toBe("missing");
    expect(getService(db, enabled.service.id).state).toBe("missing");
    expect(getService(db, disabled.service.id).state).toBe("missing");
    expect(getService(db, ignored.service.id).state).toBe("ignored");
    expect(getService(db, discovered.service.id).updatedAt).toBe(5000);

    expect(
      markMissingServices(db, server.id, [{ type: "compose", identifier: "seen" }], 6000),
    ).toBe(0);
  });

  it("returns undefined for a missing row and NOT_FOUND from getService", () => {
    const db = createTestDb();

    expect(getServiceRow(db, "missing")).toBeUndefined();
    expect(errorCodeOf(() => getService(db, "missing"))).toBe("NOT_FOUND");
  });

  it("lists services with state and type filters", () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const compose = upsertDiscoveredService(db, server.id, composeCandidate(), 1000);
    const git = upsertDiscoveredService(
      db,
      server.id,
      {
        type: "git",
        name: "api",
        identifier: "/srv/api",
        path: "/srv/api",
        config: {
          repoPath: "/srv/api",
          branch: null,
          remote: null,
          buildCommand: null,
          restartCommand: null,
          restartKind: null,
          systemdUnit: null,
          composeProject: null,
        },
      },
      1000,
    );
    setServiceState(db, compose.service.id, "enabled");

    expect(listServicesByServer(db, server.id)).toHaveLength(2);
    expect(listServicesByServer(db, server.id, { state: "enabled" }).map((s) => s.id)).toEqual([
      compose.service.id,
    ]);
    expect(
      listServicesByServer(db, server.id, { state: ["discovered", "missing"] }).map((s) => s.id),
    ).toEqual([git.service.id]);
    expect(listServicesByServer(db, server.id, { type: "git" }).map((s) => s.id)).toEqual([
      git.service.id,
    ]);
  });

  it("updates validated config and rejects configs for another type", () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const service = upsertDiscoveredService(db, server.id, composeCandidate(), 1000).service;

    const updated = updateServiceConfig(db, service.id, {
      ...composeCandidate().config,
      buildServices: ["api", "worker"],
    });
    expect(composeConfigOf(updated).buildServices).toEqual(["api", "worker"]);

    expect(
      errorCodeOf(() =>
        updateServiceConfig(db, service.id, {
          ...composeCandidate().config,
          workdir: "relative",
        }),
      ),
    ).toBe("CONFIG_INVALID");
    expect(getService(db, service.id).config).toEqual(updated.config);

    expect(
      errorCodeOf(() => updateServiceConfig(db, service.id, { repoPath: "/srv/app" } as never)),
    ).toBe("CONFIG_INVALID");
    expect(errorCodeOf(() => updateServiceConfig(db, "missing", composeCandidate().config))).toBe(
      "NOT_FOUND",
    );
  });

  it("sets service state and lists enabled services", () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const first = upsertDiscoveredService(db, server.id, composeCandidate(), 1000);
    const second = upsertDiscoveredService(
      db,
      server.id,
      composeCandidate({ name: "second", identifier: "second" }),
      1000,
    );

    setServiceState(db, first.service.id, "enabled");
    expect(getService(db, first.service.id).state).toBe("enabled");
    expect(listEnabledServices(db, server.id).map((s) => s.id)).toEqual([first.service.id]);

    expect(errorCodeOf(() => setServiceState(db, "missing", "enabled"))).toBe("NOT_FOUND");
    expect(second.service.state).toBe("discovered");
  });

  it("updates service status and appends a check in one transaction", () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const service = upsertDiscoveredService(db, server.id, composeCandidate(), 1000).service;

    updateServiceCheck(
      db,
      service.id,
      {
        status: "update_available",
        currentVersion: "1.0.0",
        availableVersion: "1.1.0",
        updateAvailable: true,
        details: { behind: 3 },
      },
      5000,
    );

    const refreshed = getService(db, service.id);
    expect(refreshed.status).toBe("update_available");
    expect(refreshed.currentVersion).toBe("1.0.0");
    expect(refreshed.availableVersion).toBe("1.1.0");
    expect(refreshed.updateAvailable).toBe(true);
    expect(refreshed.lastCheckedAt).toBe(5000);
    expect(refreshed.updatedAt).toBe(5000);
    expect(refreshed.lastError).toBeNull();

    expect(listServiceChecks(db, service.id)).toHaveLength(1);
    expect(listServiceChecks(db, service.id)[0]?.details).toEqual({ behind: 3 });

    updateServiceCheck(
      db,
      service.id,
      {
        status: "error",
        currentVersion: null,
        availableVersion: null,
        updateAvailable: false,
        details: {},
        errorCode: "COMMAND_FAILED",
        errorMessage: "boom",
      },
      6000,
    );

    const failed = getService(db, service.id);
    expect(failed.status).toBe("error");
    expect(failed.updateAvailable).toBe(false);
    expect(failed.currentVersion).toBeNull();
    expect(failed.lastError).toBe("boom");
    expect(failed.lastCheckedAt).toBe(6000);

    const checks = listServiceChecks(db, service.id);
    expect(checks).toHaveLength(2);
    expect(checks[0]?.checkedAt).toBe(6000);
    expect(checks[0]?.details).toEqual({
      errorCode: "COMMAND_FAILED",
      errorMessage: "boom",
    });

    expect(
      errorCodeOf(() =>
        updateServiceCheck(
          db,
          "missing",
          {
            status: "ok",
            currentVersion: null,
            availableVersion: null,
            updateAvailable: false,
            details: {},
          },
          7000,
        ),
      ),
    ).toBe("NOT_FOUND");
  });

  it("deletes only services that are not enabled", () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const service = upsertDiscoveredService(db, server.id, composeCandidate(), 1000).service;

    setServiceState(db, service.id, "enabled");
    expect(errorCodeOf(() => deleteServiceIfNotEnabled(db, service.id))).toBe("SERVICE_ENABLED");
    expect(getServiceRow(db, service.id)).toBeDefined();

    setServiceState(db, service.id, "disabled");
    expect(deleteServiceIfNotEnabled(db, service.id)).toBe(true);
    expect(getServiceRow(db, service.id)).toBeUndefined();
    expect(deleteServiceIfNotEnabled(db, service.id)).toBe(false);
  });
});

describe("service checks repository", () => {
  it("inserts, lists newest first and deletes checks before a timestamp", () => {
    const db = createTestDb();
    const server = createTestServer(db);
    const service = upsertDiscoveredService(db, server.id, composeCandidate(), 1000).service;

    insertServiceCheck(
      db,
      service.id,
      {
        status: "ok",
        currentVersion: "1.0.0",
        availableVersion: "1.0.0",
        updateAvailable: false,
        details: { first: true },
      },
      2000,
    );
    insertServiceCheck(
      db,
      service.id,
      {
        status: "update_available",
        currentVersion: "1.0.0",
        availableVersion: "1.1.0",
        updateAvailable: true,
        details: { second: true },
      },
      3000,
    );

    const checks = listServiceChecks(db, service.id);
    expect(checks.map((check) => check.checkedAt)).toEqual([3000, 2000]);
    expect(checks[0]?.availableVersion).toBe("1.1.0");

    expect(deleteServiceChecksBefore(db, 3000)).toBe(1);
    expect(listServiceChecks(db, service.id).map((check) => check.checkedAt)).toEqual([3000]);
    expect(deleteServiceChecksBefore(db, 4000)).toBe(1);
    expect(listServiceChecks(db, service.id)).toEqual([]);
  });
});
