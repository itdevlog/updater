import { nanoid } from "nanoid";
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db";
import {
  createServer,
  setServerFingerprint,
  updateServerStatus,
} from "@/lib/db/repositories/servers";
import { replacePackageUpdates } from "@/lib/db/repositories/packages";
import {
  setServiceState,
  updateServiceCheck,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import { jobs } from "@/lib/db/schema";
import type { ServiceCandidate } from "@/lib/domain/service";
import type { ServerRow } from "@/lib/db/repositories/servers";
import {
  classifyFoundState,
  classifyTableState,
  deriveHostKeyState,
  freshnessFor,
  getServerDetail,
  parseServerDetailQuery,
  resolveRefreshOverride,
  serverDetailFormFields,
  serverDetailHref,
  serviceStatusView,
  summarizeScanCoverage,
  tableRefreshSignature,
  tableStateMessageKey,
  tableStateRetryKey,
} from "@/lib/views/server-detail";
import { createTestDb } from "../../helpers/db";

const CONFIRMED = `SHA256:${"a".repeat(43)}`;

const compose: ServiceCandidate = {
  type: "compose",
  name: "web",
  identifier: "web",
  path: "/srv/web",
  config: {
    projectName: "web",
    configFiles: ["/srv/web/compose.yml"],
    workdir: "/srv/web",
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
    buildCommand: null,
    restartCommand: null,
    restartKind: null,
    systemdUnit: null,
    composeProject: null,
  },
};

interface Setup {
  db: Database;
  server: ServerRow;
}

const databases: Database[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.$client.close();
  }
});

function setup(): Setup {
  const db = createTestDb();
  databases.push(db);
  const server = createServer(db, {
    name: "vps-1",
    host: "192.0.2.10",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: CONFIRMED,
  });

  return { db, server };
}

function insertJob(
  db: Database,
  serverId: string,
  values: {
    kind?: string;
    status?: string;
    createdAt?: number;
    startedAt?: number | null;
    finishedAt?: number | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    result?: unknown;
  } = {},
): string {
  const id = nanoid();
  const createdAt = values.createdAt ?? 1_000;

  db.insert(jobs)
    .values({
      id,
      kind: values.kind ?? "check",
      serverId,
      status: values.status ?? "queued",
      createdAt,
      startedAt: values.startedAt ?? null,
      finishedAt: values.finishedAt ?? null,
      errorCode: values.errorCode ?? null,
      errorMessage: values.errorMessage ?? null,
      result: values.result === undefined ? null : JSON.stringify(values.result),
    })
    .run();

  return id;
}

function completeCoverage() {
  return {
    compose: { status: "complete", roots: ["/srv"] },
    container: { status: "complete", roots: [] },
    systemd: { status: "complete", roots: [] },
    git: { status: "complete", roots: ["/srv"] },
  };
}

describe("getServerDetail", () => {
  it("returns the brief view data with the one-argument form", async () => {
    const { db, server } = setup();
    const enabled = upsertDiscoveredService(db, server.id, compose, 1_000).service;
    setServiceState(db, enabled.id, "enabled");
    updateServiceCheck(
      db,
      enabled.id,
      {
        status: "update_available",
        currentVersion: "1.0.0",
        availableVersion: "1.1.0",
        updateAvailable: true,
        details: {},
      },
      2_000,
    );
    upsertDiscoveredService(db, server.id, { ...git, name: "candidate" }, 1_000);
    replacePackageUpdates(
      db,
      server.id,
      [{ package: "curl", currentVersion: "1:8.5", newVersion: "1:8.6", isSecurity: true }],
      3_000,
    );

    const detail = await getServerDetail(db, server.id);

    expect(detail.services.map((service) => service.state)).toContain("enabled");
    expect(detail.found.every((service) => service.state === "discovered")).toBe(true);
    expect(detail.packages[0]?.package).toBe("curl");
    expect(detail.server.id).toBe(server.id);
    expect(detail.fingerprint).toBe(CONFIRMED);
    expect(detail.hostKey.state).toBe("confirmed");
  });

  it("filters, sorts, and paginates services with a stable id tie-breaker", async () => {
    const { db, server } = setup();
    const enabled = upsertDiscoveredService(db, server.id, compose, 1_000).service;
    setServiceState(db, enabled.id, "enabled");
    upsertDiscoveredService(db, server.id, { ...git, name: "zeta" }, 1_000);
    upsertDiscoveredService(
      db,
      server.id,
      { ...git, name: "alpha", identifier: "/srv/alpha" },
      1_000,
    );

    const filtered = await getServerDetail(db, server.id, { state: "enabled" });
    expect(filtered.services.map((service) => service.id)).toEqual([enabled.id]);
    expect(filtered.servicesTotal).toBe(1);
    expect(filtered.servicesRegistryTotal).toBe(3);

    const typed = await getServerDetail(db, server.id, { type: "git" });
    expect(typed.services.map((service) => service.name)).toEqual(["alpha", "zeta"]);

    const sortedDesc = await getServerDetail(db, server.id, {
      sort: "name",
      order: "desc",
    });
    expect(sortedDesc.services.map((service) => service.name)).toEqual(["zeta", "web", "alpha"]);
  });

  it("uses pageSize 50/100 and keeps pages deterministic", async () => {
    const { db, server } = setup();
    for (let index = 0; index < 55; index += 1) {
      upsertDiscoveredService(
        db,
        server.id,
        {
          ...git,
          name: `svc-${String(index).padStart(2, "0")}`,
          identifier: `/srv/svc-${index}`,
        },
        1_000,
      );
    }

    const first = await getServerDetail(db, server.id, { page: 1, pageSize: 50, sort: "name" });
    const second = await getServerDetail(db, server.id, { page: 2, pageSize: 50, sort: "name" });
    const repeated = await getServerDetail(db, server.id, {
      page: 2,
      pageSize: 50,
      sort: "name",
    });

    expect(first.services).toHaveLength(50);
    expect(second.services).toHaveLength(5);
    expect(repeated.services.map((service) => service.id)).toEqual(
      second.services.map((service) => service.id),
    );
    expect(first.servicesTotal).toBe(55);
  });

  it("reports found coverage and distinguishes an unscanned registry from a complete empty one", async () => {
    const { db, server } = setup();
    upsertDiscoveredService(db, server.id, compose, 1_000);

    const unscanned = await getServerDetail(db, server.id);
    expect(unscanned.scan.status).toBe("unknown");
    expect(unscanned.foundState).toBe("ready");
    expect(unscanned.foundTotal).toBe(1);

    insertJob(db, server.id, {
      kind: "scan",
      status: "succeeded",
      createdAt: 2_000,
      startedAt: 2_100,
      finishedAt: 2_200,
      result: {
        warnings: ["docker socket is partial"],
        coverage: {
          ...completeCoverage(),
          compose: { status: "partial", roots: ["/srv"] },
        },
        counts: { created: 1, updated: 0, missing: 0 },
      },
    });

    const partial = await getServerDetail(db, server.id);
    expect(partial.scan.status).toBe("partial");
    expect(partial.scan.warnings).toEqual(["docker socket is partial"]);
    expect(partial.scan.partialTypes).toEqual(["compose"]);
    expect(partial.scan.counts.created).toBe(1);
    expect(partial.foundState).toBe("partial");

    const emptyDb = createTestDb();
    databases.push(emptyDb);
    const emptyServer = createServer(emptyDb, {
      name: "empty",
      host: "192.0.2.20",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: CONFIRMED,
    });
    const emptyUnscanned = await getServerDetail(emptyDb, emptyServer.id);
    expect(emptyUnscanned.foundTotal).toBe(0);
    expect(emptyUnscanned.foundState).toBe("not-scanned");

    insertJob(emptyDb, emptyServer.id, {
      kind: "scan",
      status: "succeeded",
      createdAt: 3_000,
      result: { warnings: [], coverage: completeCoverage(), counts: {} },
    });

    const empty = await getServerDetail(emptyDb, emptyServer.id);
    expect(empty.foundTotal).toBe(0);
    expect(empty.foundState).toBe("empty");
  });

  it("derives a distinct actionable host key mismatch state from the latest job", async () => {
    const { db, server } = setup();
    updateServerStatus(db, server.id, { status: "offline", lastError: "connection refused" });

    const mismatchId = insertJob(db, server.id, {
      kind: "check",
      status: "failed",
      createdAt: 10_000,
      finishedAt: 10_100,
      errorCode: "HOST_KEY_MISMATCH",
      errorMessage: "SSH host key does not match the confirmed fingerprint",
    });

    const detail = await getServerDetail(db, server.id);

    expect(detail.server.lastSeenAt).toBeNull();
    expect(detail.server.status).toBe("offline");
    expect(detail.hostKey).toMatchObject({
      state: "mismatch",
      jobId: mismatchId,
      detectedAt: 10_100,
    });

    const rotatedFingerprint = `SHA256:${"b".repeat(43)}`;
    setServerFingerprint(db, server.id, rotatedFingerprint);
    updateServerStatus(db, server.id, {
      status: "online",
      lastSeenAt: 20_000,
      lastError: null,
    });

    const rotated = await getServerDetail(db, server.id);
    expect(rotated.server.hostKeyFingerprint).toBe(rotatedFingerprint);
    expect(rotated.server.lastSeenAt).toBe(20_000);
    expect(rotated.hostKey.state).toBe("confirmed");
    // Rotation does not delete historical job evidence.
    expect(rotated.jobsTotal).toBe(1);
  });

  it("applies found type filters and history job filters", async () => {
    const { db, server } = setup();
    upsertDiscoveredService(db, server.id, compose, 1_000);
    upsertDiscoveredService(db, server.id, { ...git, name: "candidate" }, 1_000);
    insertJob(db, server.id, {
      kind: "scan",
      status: "failed",
      createdAt: 2_000,
      errorCode: "COMMAND_FAILED",
    });
    insertJob(db, server.id, {
      kind: "check",
      status: "succeeded",
      createdAt: 3_000,
    });

    const found = await getServerDetail(db, server.id, { tab: "found", type: "git" });
    expect(found.found.map((service) => service.name)).toEqual(["candidate"]);
    expect(found.foundTotal).toBe(1);
    expect(found.foundRegistryTotal).toBe(2);

    const emptyFilter = await getServerDetail(db, server.id, {
      tab: "found",
      type: "systemd",
    });
    expect(emptyFilter.foundTotal).toBe(0);
    expect(emptyFilter.foundRegistryTotal).toBe(2);

    const history = await getServerDetail(db, server.id, {
      tab: "history",
      jobStatus: "failed",
      jobKind: "scan",
    });
    expect(history.jobs.map((job) => job.kind)).toEqual(["scan"]);
    expect(history.jobsTotal).toBe(1);
    expect(history.jobsRegistryTotal).toBe(2);
  });

  it("paginates job history and exposes active jobs", async () => {
    const { db, server } = setup();
    const activeId = insertJob(db, server.id, {
      kind: "scan",
      status: "running",
      createdAt: 4_000,
      startedAt: 4_100,
    });
    const terminalId = insertJob(db, server.id, {
      kind: "check",
      status: "succeeded",
      createdAt: 3_000,
      startedAt: 3_100,
      finishedAt: 3_200,
    });

    const detail = await getServerDetail(db, server.id);

    expect(detail.activeJobs.map((job) => job.id)).toEqual([activeId]);
    expect(detail.jobsTotal).toBe(2);
    expect(detail.jobs.map((job) => job.id)).toEqual([activeId, terminalId]);
  });

  it("rejects an unknown server with NOT_FOUND", async () => {
    const { db } = setup();

    await expect(getServerDetail(db, "missing-server")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("server detail query and URL state", () => {
  it("parses tab, filter, sort, page and pageSize", () => {
    expect(
      parseServerDetailQuery({
        tab: "found",
        state: "enabled",
        type: "git",
        packageFilter: "security",
        jobStatus: "failed",
        jobKind: "scan",
        sort: "status",
        order: "desc",
        page: "3",
        pageSize: "100",
      }),
    ).toEqual({
      tab: "found",
      state: "enabled",
      type: "git",
      packageFilter: "security",
      jobStatus: "failed",
      jobKind: "scan",
      sort: "status",
      order: "desc",
      page: 3,
      pageSize: 100,
    });
  });

  it("falls back to safe defaults for invalid URL values", () => {
    expect(parseServerDetailQuery({ page: "-1", pageSize: "77", tab: "bogus" })).toEqual({
      tab: "services",
      state: "all",
      type: "all",
      packageFilter: "all",
      jobStatus: "all",
      jobKind: "all",
      sort: "name",
      order: "asc",
      page: 1,
      pageSize: 50,
    });
  });

  it("builds URL-backed links that survive a round trip", () => {
    const parsed = parseServerDetailQuery({
      tab: "found",
      state: "enabled",
      type: "git",
      packageFilter: "security",
      jobStatus: "failed",
      jobKind: "scan",
      sort: "status",
      order: "desc",
      page: "3",
      pageSize: "100",
    });
    const href = serverDetailHref("srv-1", parsed, { tab: "services", page: 1 });
    expect(href).toBe(
      "/servers/srv-1?state=enabled&type=git&packageFilter=security&jobStatus=failed&jobKind=scan&sort=status&order=desc&pageSize=100",
    );

    const roundTrip = parseServerDetailQuery(
      Object.fromEntries(new URL(href, "http://updater.local").searchParams),
    );
    expect(roundTrip).toEqual({
      tab: "services",
      state: "enabled",
      type: "git",
      packageFilter: "security",
      jobStatus: "failed",
      jobKind: "scan",
      sort: "status",
      order: "desc",
      page: 1,
      pageSize: 100,
    });
    expect(serverDetailHref("srv-1", parseServerDetailQuery({}))).toBe("/servers/srv-1");
  });

  it("preserves pageSize and other URL state when submitting each filter form", () => {
    const query = parseServerDetailQuery({
      page: "4",
      pageSize: "100",
      state: "enabled",
      type: "git",
      packageFilter: "security",
      jobStatus: "failed",
      jobKind: "scan",
      sort: "status",
      order: "desc",
    });

    const packages = serverDetailFormFields(query, "packages", ["packageFilter"]);
    const found = serverDetailFormFields(query, "found", ["type"]);
    const history = serverDetailFormFields(query, "history", ["jobStatus", "jobKind"]);

    for (const fields of [packages, found, history]) {
      expect(fields).toContainEqual({ name: "pageSize", value: "100" });
      expect(fields).not.toContainEqual(expect.objectContaining({ name: "page" }));
    }

    expect(packages).toEqual([
      { name: "tab", value: "packages" },
      { name: "state", value: "enabled" },
      { name: "type", value: "git" },
      { name: "jobStatus", value: "failed" },
      { name: "jobKind", value: "scan" },
      { name: "sort", value: "status" },
      { name: "order", value: "desc" },
      { name: "pageSize", value: "100" },
    ]);
    expect(found).toEqual([
      { name: "tab", value: "found" },
      { name: "state", value: "enabled" },
      { name: "packageFilter", value: "security" },
      { name: "jobStatus", value: "failed" },
      { name: "jobKind", value: "scan" },
      { name: "sort", value: "status" },
      { name: "order", value: "desc" },
      { name: "pageSize", value: "100" },
    ]);
    expect(history).toEqual([
      { name: "tab", value: "history" },
      { name: "state", value: "enabled" },
      { name: "type", value: "git" },
      { name: "packageFilter", value: "security" },
      { name: "sort", value: "status" },
      { name: "order", value: "desc" },
      { name: "pageSize", value: "100" },
    ]);
  });

  it("omits default-valued filter fields while keeping an explicit non-default pageSize", () => {
    const query = parseServerDetailQuery({ pageSize: "100" });
    const fields = serverDetailFormFields(query, "history", ["jobStatus", "jobKind"]);

    expect(fields).toEqual([
      { name: "tab", value: "history" },
      { name: "pageSize", value: "100" },
    ]);
  });
});

describe("table state matrix", () => {
  it("distinguishes initial loading, background refresh, empty and error states", () => {
    expect(classifyTableState({ loading: true, total: 0, registryTotal: 0 })).toBe(
      "initial-loading",
    );
    expect(classifyTableState({ refreshing: true, total: 5, registryTotal: 5 })).toBe(
      "background-refresh",
    );
    expect(classifyTableState({ error: true, total: 0, registryTotal: 0 })).toBe("error");
    expect(classifyTableState({ error: true, total: 5, registryTotal: 5 })).toBe("error-with-data");
    expect(classifyTableState({ total: 0, registryTotal: 0 })).toBe("empty-registry");
    expect(classifyTableState({ total: 0, registryTotal: 5, filterActive: true })).toBe(
      "empty-filter",
    );
    expect(classifyTableState({ total: 3, registryTotal: 5 })).toBe("ready");
  });

  it("classifies freshness from success timestamps", () => {
    const now = 10 * 24 * 60 * 60_000;
    expect(freshnessFor(null, now)).toBe("unknown");
    expect(freshnessFor(now - 25 * 60 * 60_000, now)).toBe("stale");
    expect(freshnessFor(now - 60_000, now)).toBe("fresh");
  });

  it("maps every table state and retry action for each server-detail table", () => {
    const states = [
      "initial-loading",
      "background-refresh",
      "empty-registry",
      "empty-filter",
      "error",
      "error-with-data",
    ] as const;

    for (const table of ["services", "packages", "found", "history"] as const) {
      for (const state of states) {
        expect(tableStateMessageKey(table, state)).toMatch(/^serverDetail\./);
      }
      expect(tableStateMessageKey(table, "ready")).toBeNull();
      expect(tableStateRetryKey(table)).toMatch(/retry/);
    }
  });

  it("invalidates a refresh override when newer server content arrives", () => {
    const refreshed = { status: "update_available" };
    const server = { status: "ok" };
    const signature = tableRefreshSignature(["services", 1], [{ id: "one", status: "ok" }]);
    const changed = tableRefreshSignature(
      ["services", 1],
      [{ id: "one", status: "update_available" }],
    );

    expect(signature).not.toBe(changed);
    expect(resolveRefreshOverride({ signature, data: refreshed }, signature, server)).toBe(
      refreshed,
    );
    expect(resolveRefreshOverride({ signature, data: refreshed }, changed, server)).toBe(server);
    expect(resolveRefreshOverride(null, changed, server)).toBe(server);
  });

  it("renders ok/no updates, update available, unknown/stale and error with text keys", () => {
    const now = 10 * 24 * 60 * 60_000;

    expect(
      serviceStatusView({ status: "ok", updateAvailable: false, lastCheckedAt: now }, now),
    ).toMatchObject({
      labelKey: "serverDetail.services.status.noUpdates",
      stale: false,
      hasUpdate: false,
    });
    expect(
      serviceStatusView(
        { status: "update_available", updateAvailable: true, lastCheckedAt: now },
        now,
      ),
    ).toMatchObject({ labelKey: "serverDetail.services.status.updateAvailable", hasUpdate: true });
    expect(
      serviceStatusView({ status: "unknown", updateAvailable: false, lastCheckedAt: null }, now),
    ).toMatchObject({ labelKey: "serverDetail.services.status.unknown", stale: true });
    expect(
      serviceStatusView({ status: "error", updateAvailable: false, lastCheckedAt: now }, now),
    ).toMatchObject({ labelKey: "serverDetail.services.status.error" });
    expect(
      serviceStatusView(
        { status: "ok", updateAvailable: false, lastCheckedAt: now - 25 * 60 * 60_000 },
        now,
      ).stale,
    ).toBe(true);
  });
});

describe("scan coverage and host key derivation", () => {
  it("summarizes saved scan coverage and never turns partial coverage into an empty registry", () => {
    const partial = summarizeScanCoverage(
      {
        warnings: ["partial docker"],
        coverage: {
          ...completeCoverage(),
          container: { status: "partial", roots: ["/srv"] },
        },
        counts: { created: 2, updated: 1, missing: 0 },
      },
      { id: "scan-1", createdAt: 100, finishedAt: 200 },
    );

    expect(partial).toMatchObject({
      jobId: "scan-1",
      finishedAt: 200,
      status: "partial",
      warnings: ["partial docker"],
      partialTypes: ["container"],
    });
    expect(classifyFoundState(0, partial)).toBe("partial");

    const complete = summarizeScanCoverage(
      { warnings: [], coverage: completeCoverage(), counts: {} },
      { id: "scan-2", createdAt: 300, finishedAt: 400 },
    );
    expect(classifyFoundState(0, complete)).toBe("empty");
    expect(classifyFoundState(3, complete)).toBe("ready");

    const unknown = summarizeScanCoverage(undefined, null);
    expect(unknown.status).toBe("unknown");
    expect(classifyFoundState(0, unknown)).toBe("not-scanned");
  });

  it("detects mismatch from an error code or legacy lastError text", () => {
    expect(
      deriveHostKeyState({ fingerprint: null, mismatchJob: null, lastError: null }).state,
    ).toBe("unconfirmed");
    expect(
      deriveHostKeyState({ fingerprint: CONFIRMED, mismatchJob: null, lastError: null }).state,
    ).toBe("confirmed");
    expect(
      deriveHostKeyState({
        fingerprint: CONFIRMED,
        mismatchJob: { id: "job-1", detectedAt: 500 },
        lastError: null,
      }),
    ).toMatchObject({ state: "mismatch", jobId: "job-1", detectedAt: 500 });
    expect(
      deriveHostKeyState({
        fingerprint: CONFIRMED,
        mismatchJob: null,
        lastError: "SSH host key does not match the confirmed fingerprint",
      }).state,
    ).toBe("mismatch");
  });

  it("treats a mismatch as active only until a later successful connection", () => {
    expect(
      deriveHostKeyState({
        fingerprint: CONFIRMED,
        mismatchJob: { id: "job-1", detectedAt: 500 },
        lastError: null,
        lastSeenAt: 400,
      }).state,
    ).toBe("mismatch");
    expect(
      deriveHostKeyState({
        fingerprint: CONFIRMED,
        mismatchJob: { id: "job-1", detectedAt: 500 },
        lastError: null,
        lastSeenAt: 600,
      }).state,
    ).toBe("confirmed");
  });
});
