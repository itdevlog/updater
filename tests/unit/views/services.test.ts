import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db";
import { createServer } from "@/lib/db/repositories/servers";
import {
  setServiceState,
  updateServiceCheck,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import type { ServiceCandidate } from "@/lib/domain/service";
import {
  getServicesPageData,
  parseServicesPageQuery,
  servicesPageHref,
} from "@/lib/views/services";
import { isServicesFilterActive } from "@/lib/views/services-state";
import { createTestDb, createTestFileDb } from "../../helpers/db";

const CONFIRMED = `SHA256:${"a".repeat(43)}`;

function gitCandidate(name: string, repoPath: string): ServiceCandidate {
  return {
    type: "git",
    name,
    identifier: repoPath,
    path: repoPath,
    config: {
      repoPath,
      branch: "main",
      remote: "origin",
      buildCommand: null,
      restartCommand: null,
      restartKind: null,
      systemdUnit: null,
      composeProject: null,
    },
  };
}

function composeCandidate(name: string, workdir: string): ServiceCandidate {
  return {
    type: "compose",
    name,
    identifier: name,
    path: workdir,
    config: {
      projectName: name,
      configFiles: [`${workdir}/compose.yml`],
      workdir,
      buildServices: [],
    },
  };
}

const databases: Database[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.$client.close();
  }
});

interface Fixture {
  db: Database;
  alphaId: string;
  betaId: string;
  updateId: string;
  currentId: string;
  unknownId: string;
  errorId: string;
}

function setup(): Fixture {
  const db = createTestDb();
  databases.push(db);
  const alpha = createServer(db, {
    name: "alpha",
    host: "192.0.2.10",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: CONFIRMED,
    tags: ["prod", "web"],
  });
  const beta = createServer(db, {
    name: "beta",
    host: "192.0.2.11",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: CONFIRMED,
    tags: ["prod"],
  });

  const update = upsertDiscoveredService(
    db,
    alpha.id,
    gitCandidate("api", "/srv/api"),
    1_000,
  ).service;
  setServiceState(db, update.id, "enabled");
  updateServiceCheck(
    db,
    update.id,
    {
      status: "update_available",
      currentVersion: "abc",
      availableVersion: "def",
      updateAvailable: true,
      details: {},
    },
    2_000,
  );

  const current = upsertDiscoveredService(
    db,
    alpha.id,
    composeCandidate("web", "/srv/web"),
    1_000,
  ).service;
  setServiceState(db, current.id, "enabled");
  updateServiceCheck(
    db,
    current.id,
    {
      status: "ok",
      currentVersion: "1.0.0",
      availableVersion: null,
      updateAvailable: false,
      details: {},
    },
    1_500,
  );

  const unknown = upsertDiscoveredService(
    db,
    beta.id,
    gitCandidate("worker", "/srv/worker"),
    1_000,
  ).service;
  setServiceState(db, unknown.id, "disabled");

  const error = upsertDiscoveredService(
    db,
    beta.id,
    {
      type: "systemd",
      name: "db",
      identifier: "db.service",
      path: null,
      config: { unit: "db.service", repoPath: null, updateCommand: null },
    },
    1_000,
  ).service;
  updateServiceCheck(
    db,
    error.id,
    {
      status: "error",
      currentVersion: null,
      availableVersion: null,
      updateAvailable: false,
      details: {},
      errorMessage: "failed",
    },
    3_000,
  );

  return {
    db,
    alphaId: alpha.id,
    betaId: beta.id,
    updateId: update.id,
    currentId: current.id,
    unknownId: unknown.id,
    errorId: error.id,
  };
}

describe("getServicesPageData", () => {
  it("filters by update status, sorts by server and is stable across calls", async () => {
    const { db, updateId } = setup();

    const page = await getServicesPageData(db, {
      updateStatus: "update_available",
      sort: "server",
      page: 1,
      pageSize: 50,
    });
    const again = await getServicesPageData(db, {
      updateStatus: "update_available",
      sort: "server",
      page: 1,
      pageSize: 50,
    });

    expect(page.rows).toHaveLength(1);
    expect(page.rows.every((row) => row.check.status === "update_available")).toBe(true);
    expect(page.rows[0]?.id).toBe(updateId);
    expect(page.rows[0]?.serverName).toBe("alpha");
    expect(page.rows[0]?.lastSuccessfulCheckAt).toBe(2_000);
    expect(page.rows[0]?.check).toMatchObject({
      status: "update_available",
      updateAvailable: true,
      currentVersion: "abc",
      availableVersion: "def",
      lastSuccessfulCheckAt: 2_000,
    });
    expect(page.total).toBe(1);
    expect(page.registryTotal).toBe(4);
    expect(again.rows).toEqual(page.rows);
  });

  it("keeps unknown distinct from up-to-date and error", async () => {
    const { db, unknownId } = setup();

    const unknown = await getServicesPageData(db, { updateStatus: "unknown" });
    const current = await getServicesPageData(db, { updateStatus: "ok" });
    const error = await getServicesPageData(db, { updateStatus: "error" });

    expect(unknown.rows.map((row) => row.id)).toEqual([unknownId]);
    expect(unknown.rows[0]?.check.status).toBe("unknown");
    expect(current.rows).toHaveLength(1);
    expect(current.rows[0]?.check.status).toBe("ok");
    expect(error.rows).toHaveLength(1);
    expect(error.rows[0]?.check.status).toBe("error");
  });

  it("supports server, tag, type, state and search filters", async () => {
    const { db, alphaId } = setup();

    const byServer = await getServicesPageData(db, { serverId: alphaId });
    expect(byServer.rows).toHaveLength(2);

    const byTag = await getServicesPageData(db, { tag: "web" });
    expect(byTag.rows).toHaveLength(2);
    expect(byTag.rows.every((row) => row.serverId === alphaId)).toBe(true);

    const byType = await getServicesPageData(db, { type: "git" });
    expect(byType.rows.map((row) => row.name).sort()).toEqual(["api", "worker"]);

    const byState = await getServicesPageData(db, { state: "enabled" });
    expect(byState.rows.map((row) => row.name).sort()).toEqual(["api", "web"]);

    const byServiceSearch = await getServicesPageData(db, { search: "worker" });
    expect(byServiceSearch.rows).toHaveLength(1);
    expect(byServiceSearch.rows[0]?.name).toBe("worker");

    const byPathSearch = await getServicesPageData(db, { search: "/srv/web" });
    expect(byPathSearch.rows.map((row) => row.name)).toEqual(["web"]);

    const byServerSearch = await getServicesPageData(db, { search: "alpha" });
    expect(byServerSearch.rows).toHaveLength(2);
  });

  it("searches Cyrillic case-insensitively by service name, path and server name", async () => {
    const db = createTestDb();
    databases.push(db);
    const server = createServer(db, {
      name: "СЕВЕРНЫЙ",
      host: "192.0.2.20",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: CONFIRMED,
    });
    const app = upsertDiscoveredService(
      db,
      server.id,
      gitCandidate("Приложение", "/srv/Приложение"),
      1_000,
    ).service;
    const unit = upsertDiscoveredService(
      db,
      server.id,
      {
        type: "systemd",
        name: "Служба",
        identifier: "СЛУЖБА.service",
        path: null,
        config: { unit: "служба.service", repoPath: null, updateCommand: null },
      },
      1_000,
    ).service;

    const byName = await getServicesPageData(db, { search: "ПРИЛОЖЕНИЕ" });
    const byPath = await getServicesPageData(db, { search: "/SRV/ПРИЛОЖЕНИЕ" });
    const byIdentifier = await getServicesPageData(db, { search: "служба" });
    const byServer = await getServicesPageData(db, { search: "северный" });

    expect(byName.rows.map((row) => row.id)).toEqual([app.id]);
    expect(byPath.rows.map((row) => row.id)).toEqual([app.id]);
    expect(byIdentifier.rows.map((row) => row.id)).toEqual([unit.id]);
    expect(byServer.rows.map((row) => row.id).sort()).toEqual([app.id, unit.id].sort());
  });

  it("registers the shared casefold helper for memory and file databases", () => {
    const memory = createTestDb();
    databases.push(memory);
    const file = createTestFileDb();

    try {
      for (const database of [memory, file.db]) {
        const row = database.$client.prepare("select casefold(?) as value").get("ПРИЛОЖЕНИЕ") as {
          value: string;
        };
        expect(row.value).toBe("приложение");
      }
    } finally {
      file.cleanup();
    }
  });

  it("uses the unique id as a stable tie-breaker across a page boundary", async () => {
    const db = createTestDb();
    databases.push(db);
    const server = createServer(db, {
      name: "ties",
      host: "192.0.2.21",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: CONFIRMED,
    });

    for (let index = 0; index < 60; index += 1) {
      const service = upsertDiscoveredService(
        db,
        server.id,
        gitCandidate("same", `/srv/same-${index}`),
        1_000,
      ).service;
      updateServiceCheck(
        db,
        service.id,
        {
          status: "ok",
          currentVersion: "1.0.0",
          availableVersion: null,
          updateAvailable: false,
          details: {},
        },
        2_000,
      );
    }

    const first = await getServicesPageData(db, {
      sort: "status",
      order: "asc",
      page: 1,
      pageSize: 50,
    });
    const second = await getServicesPageData(db, {
      sort: "status",
      order: "asc",
      page: 2,
      pageSize: 50,
    });
    const firstAgain = await getServicesPageData(db, {
      sort: "status",
      order: "asc",
      page: 1,
      pageSize: 50,
    });
    const ids = [...first.rows, ...second.rows].map((row) => row.id);
    const firstIds = new Set(first.rows.map((row) => row.id));

    expect(first.rows).toHaveLength(50);
    expect(second.rows).toHaveLength(10);
    expect(new Set(ids).size).toBe(60);
    expect(ids).toEqual([...ids].sort());
    expect(second.rows.every((row) => !firstIds.has(row.id))).toBe(true);
    expect(firstAgain.rows).toEqual(first.rows);
  });

  it("distinguishes an empty registry from an empty filter result", async () => {
    const { db } = setup();
    const filtered = await getServicesPageData(db, { search: "no-such-service" });

    expect(filtered.total).toBe(0);
    expect(filtered.registryTotal).toBe(4);

    const emptyDb = createTestDb();
    databases.push(emptyDb);
    const empty = await getServicesPageData(emptyDb, {});

    expect(empty.total).toBe(0);
    expect(empty.registryTotal).toBe(0);
  });

  it("paginates at 50/100 with a deterministic id tie-breaker", async () => {
    const { db } = setup();

    const first = await getServicesPageData(db, { sort: "server", page: 1, pageSize: 50 });
    const second = await getServicesPageData(db, { sort: "server", page: 2, pageSize: 50 });

    expect(first.rows.map((row) => row.name)).toEqual(["api", "web", "db", "worker"]);
    expect(second.rows).toEqual([]);
    expect(second.total).toBe(4);

    const hundred = await getServicesPageData(db, { sort: "server", page: 1, pageSize: 100 });
    expect(hundred.rows).toHaveLength(4);
  });

  it("parses URL query defaults and canonical hrefs", () => {
    expect(parseServicesPageQuery({})).toMatchObject({
      type: "all",
      state: "all",
      updateStatus: "all",
      sort: "server",
      order: "asc",
      page: 1,
      pageSize: 50,
    });
    expect(parseServicesPageQuery({ pageSize: "100", page: "2" })).toMatchObject({
      page: 2,
      pageSize: 100,
    });
    expect(parseServicesPageQuery({ pageSize: "10" }).pageSize).toBe(50);

    const href = servicesPageHref(parseServicesPageQuery({}), {
      updateStatus: "update_available",
      page: 2,
      pageSize: 100,
    });
    const url = new URL(href, "http://updater.local");

    expect(url.pathname).toBe("/services");
    expect(url.searchParams.get("updateStatus")).toBe("update_available");
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.get("pageSize")).toBe("100");
    expect(url.searchParams.has("sort")).toBe(false);
    expect(url.searchParams.has("order")).toBe(false);
  });

  it("detects whether any list filter is active", () => {
    const base = parseServicesPageQuery({});

    expect(isServicesFilterActive(base)).toBe(false);
    expect(isServicesFilterActive({ ...base, search: "api" })).toBe(true);
    expect(isServicesFilterActive({ ...base, serverId: "srv-1" })).toBe(true);
    expect(isServicesFilterActive({ ...base, tag: "prod" })).toBe(true);
    expect(isServicesFilterActive({ ...base, updateStatus: "unknown" })).toBe(true);
    expect(isServicesFilterActive({ ...base, state: "enabled" })).toBe(true);
    expect(isServicesFilterActive({ ...base, type: "git" })).toBe(true);
  });
});
