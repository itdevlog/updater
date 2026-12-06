import { nanoid } from "nanoid";
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db";
import { jobs } from "@/lib/db/schema";
import { createServer } from "@/lib/db/repositories/servers";
import {
  getService,
  setServiceState,
  updateServiceCheck,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import type { ServiceCandidate } from "@/lib/domain/service";
import type { CommandPreview } from "@/lib/domain/command-plan";
import {
  bulkSelectionSummary,
  configDiffRows,
  deriveApplyRisks,
  getServiceDetail,
  groupPreviewByPhase,
  isStandaloneSystemdConfig,
  parseServiceDetailTab,
  serviceApplyEligibility,
  serviceDetailTabHref,
} from "@/lib/views/service-detail";
import { createTestDb } from "../../helpers/db";

const CONFIRMED = `SHA256:${"a".repeat(43)}`;

const gitConfig = {
  repoPath: "/srv/repo",
  branch: "main",
  remote: "origin",
  buildCommand: "npm run build",
  restartCommand: "sudo -n systemctl restart 'api.service'",
  restartKind: "systemd" as const,
  systemdUnit: "api.service",
  composeProject: null,
};

const gitCandidate: ServiceCandidate = {
  type: "git",
  name: "repo",
  identifier: "/srv/repo",
  path: "/srv/repo",
  config: gitConfig,
};

const containerCandidate: ServiceCandidate = {
  type: "container",
  name: "web",
  identifier: "web",
  path: null,
  config: { containerName: "web", image: "nginx:latest" },
};

const databases: Database[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.$client.close();
  }
});

function setup() {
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
    serviceId?: string | null;
    result?: unknown;
  } = {},
): string {
  const id = nanoid();
  db.insert(jobs)
    .values({
      id,
      kind: values.kind ?? "check",
      serverId,
      serviceId: values.serviceId ?? null,
      status: values.status ?? "queued",
      createdAt: values.createdAt ?? 1_000,
      result: values.result === undefined ? null : JSON.stringify(values.result),
    })
    .run();

  return id;
}

describe("getServiceDetail", () => {
  it("returns the service, server, checks, jobs and a successful-check timestamp", async () => {
    const { db, server } = setup();
    const service = upsertDiscoveredService(db, server.id, gitCandidate, 1_000).service;
    setServiceState(db, service.id, "enabled");
    updateServiceCheck(
      db,
      service.id,
      {
        status: "update_available",
        currentVersion: "abc1234",
        availableVersion: "def5678",
        updateAvailable: true,
        details: {},
      },
      2_000,
    );
    insertJob(db, server.id, {
      kind: "check",
      status: "running",
      createdAt: 3_000,
      serviceId: service.id,
    });

    const detail = await getServiceDetail(db, service.id);

    expect(detail.service.id).toBe(service.id);
    expect(detail.server.name).toBe("vps-1");
    expect(detail.checks).toHaveLength(1);
    expect(detail.checks[0]?.status).toBe("update_available");
    expect(detail.jobs).toHaveLength(1);
    expect(detail.jobs[0]?.status).toBe("running");
    expect(detail.lastSuccessfulCheckAt).toBe(2_000);
    expect(detail.eligibility).toEqual({ eligible: true, code: null, reasonKey: null });
  });

  it("reports the last successful check independently from the last failed attempt", async () => {
    const { db, server } = setup();
    const service = upsertDiscoveredService(db, server.id, gitCandidate, 1_000).service;
    setServiceState(db, service.id, "enabled");
    updateServiceCheck(
      db,
      service.id,
      {
        status: "ok",
        currentVersion: null,
        availableVersion: null,
        updateAvailable: false,
        details: {},
      },
      2_000,
    );
    updateServiceCheck(
      db,
      service.id,
      {
        status: "error",
        currentVersion: null,
        availableVersion: null,
        updateAvailable: false,
        details: {},
        errorMessage: "ssh failed",
      },
      3_000,
    );

    const detail = await getServiceDetail(db, service.id);

    expect(detail.checks.map((check) => check.status)).toEqual(["error", "ok"]);
    expect(detail.lastSuccessfulCheckAt).toBe(2_000);
    expect(detail.service.lastCheckedAt).toBe(3_000);
  });

  it("rejects an unknown service with NOT_FOUND", async () => {
    const { db } = setup();

    await expect(getServiceDetail(db, "missing")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("serviceApplyEligibility", () => {
  function enabled(candidate: ServiceCandidate) {
    const { db, server } = setup();
    const service = upsertDiscoveredService(db, server.id, candidate, 1_000).service;
    return { db, service: setServiceState(db, service.id, "enabled") };
  }

  it("marks an enabled git service with a restart target as eligible", () => {
    const { service } = enabled(gitCandidate);

    expect(serviceApplyEligibility(service)).toEqual({
      eligible: true,
      code: null,
      reasonKey: null,
    });
  });

  it("blocks containers with the documented unsupported reason", () => {
    const { service } = enabled(containerCandidate);

    expect(serviceApplyEligibility(service)).toMatchObject({
      eligible: false,
      code: "APPLY_NOT_SUPPORTED",
      reasonKey: "serviceDetail.apply.reason.container",
    });
  });

  it("blocks missing and non-enabled services with distinct reasons", () => {
    const { db, service } = enabled(gitCandidate);
    const missing = setServiceState(db, service.id, "missing");
    expect(serviceApplyEligibility(missing)).toMatchObject({
      eligible: false,
      code: "APPLY_NOT_SUPPORTED",
      reasonKey: "serviceDetail.apply.reason.missing",
    });

    const disabled = setServiceState(db, service.id, "disabled");
    expect(serviceApplyEligibility(disabled)).toMatchObject({
      eligible: false,
      code: "PREVIEW_STALE",
      reasonKey: "serviceDetail.apply.reason.notEnabled",
    });
  });

  it("rejects an enabled git service with an empty command plan", () => {
    const candidate: ServiceCandidate = {
      ...gitCandidate,
      identifier: "/srv/restartless",
      name: "restartless",
      path: "/srv/restartless",
      config: {
        ...gitConfig,
        repoPath: "/srv/restartless",
        restartCommand: null,
        restartKind: null,
        systemdUnit: null,
      },
    };
    const { service } = enabled(candidate);

    expect(serviceApplyEligibility(service)).toMatchObject({
      eligible: false,
      code: "APPLY_NOT_SUPPORTED",
      reasonKey: "serviceDetail.apply.reason.emptyPlan",
    });
  });
});

describe("preview grouping and risks", () => {
  const preview: CommandPreview[] = [
    { phase: "preflight", command: "git status", mutating: false, labelKey: "check" },
    { phase: "mutate", command: "git pull", mutating: true, labelKey: "pull" },
    { phase: "mutate", command: "npm run build", mutating: true, labelKey: "build" },
    { phase: "postcheck", command: "systemctl is-active api", mutating: false, labelKey: "active" },
  ];

  it("groups commands by phase in execution order and keeps command order", () => {
    const groups = groupPreviewByPhase(preview);

    expect(groups.map((group) => group.phase)).toEqual(["preflight", "mutate", "postcheck"]);
    expect(groups[1]?.mutating).toBe(true);
    expect(groups[1]?.commands.map((command) => command.command)).toEqual([
      "git pull",
      "npm run build",
    ]);
  });

  it("omits empty phase groups", () => {
    const groups = groupPreviewByPhase([preview[1] as CommandPreview]);

    expect(groups.map((group) => group.phase)).toEqual(["mutate"]);
  });

  it("derives dirty, diverged and unconditional no-rollback risks from stored checks", () => {
    const { db, server } = setup();
    const service = upsertDiscoveredService(db, server.id, gitCandidate, 1_000).service;
    const risks = deriveApplyRisks(getService(db, service.id), [
      {
        id: "check-1",
        serviceId: service.id,
        checkedAt: 2_000,
        status: "update_available",
        currentVersion: null,
        availableVersion: null,
        details: JSON.stringify({ dirty: true, ahead: 2, behind: 1 }),
      },
    ]);

    expect(risks.map((risk) => risk.code)).toEqual(["dirty", "diverged", "noRollback"]);
  });

  it("reads compose build-service dirtiness and ignores malformed details", () => {
    const { db, server } = setup();
    const service = upsertDiscoveredService(db, server.id, gitCandidate, 1_000).service;

    const composeRisks = deriveApplyRisks(getService(db, service.id), [
      {
        id: "check-1",
        serviceId: service.id,
        checkedAt: 2_000,
        status: "update_available",
        currentVersion: null,
        availableVersion: null,
        details: JSON.stringify({
          buildServices: [{ dirty: true, ahead: 0, behind: 2 }],
        }),
      },
    ]);
    expect(composeRisks.map((risk) => risk.code)).toEqual(["dirty", "noRollback"]);

    const malformed = deriveApplyRisks(getService(db, service.id), [
      {
        id: "check-2",
        serviceId: service.id,
        checkedAt: 3_000,
        status: "unknown",
        currentVersion: null,
        availableVersion: null,
        details: "{",
      },
    ]);
    expect(malformed.map((risk) => risk.code)).toEqual(["noRollback"]);
  });

  it("uses only the latest check when deriving risks", () => {
    const { db, server } = setup();
    const service = upsertDiscoveredService(db, server.id, gitCandidate, 1_000).service;

    const risks = deriveApplyRisks(getService(db, service.id), [
      {
        id: "latest",
        serviceId: service.id,
        checkedAt: 3_000,
        status: "ok",
        currentVersion: null,
        availableVersion: null,
        details: JSON.stringify({ dirty: false, ahead: 0, behind: 0 }),
      },
      {
        id: "older",
        serviceId: service.id,
        checkedAt: 2_000,
        status: "update_available",
        currentVersion: null,
        availableVersion: null,
        details: JSON.stringify({ dirty: true, ahead: 2, behind: 1 }),
      },
    ]);

    expect(risks.map((risk) => risk.code)).toEqual(["noRollback"]);
  });
});

describe("config diff and bulk selection", () => {
  it("returns only changed fields with explicit before/after values", () => {
    expect(
      configDiffRows(
        { repoPath: "/srv/repo", branch: "main" },
        { repoPath: "/srv/repo", branch: "release" },
      ),
    ).toEqual([
      { field: "branch", before: JSON.stringify("main"), after: JSON.stringify("release") },
    ]);

    expect(configDiffRows({ buildCommand: null }, { buildCommand: "make", unit: "api" })).toEqual([
      { field: "buildCommand", before: JSON.stringify(null), after: JSON.stringify("make") },
      { field: "unit", before: "—", after: JSON.stringify("api") },
    ]);
  });

  it("shows systemd version fields only for standalone units", () => {
    expect(isStandaloneSystemdConfig({ unit: "app.service", repoPath: null })).toBe(true);
    expect(isStandaloneSystemdConfig({ unit: "app.service", repoPath: "   " })).toBe(true);
    expect(isStandaloneSystemdConfig({ unit: "app.service" })).toBe(true);
    expect(isStandaloneSystemdConfig({ unit: "app.service", repoPath: "/srv/repo" })).toBe(false);
  });

  it("counts only current-page selections and never claims off-page rows", () => {
    expect(bulkSelectionSummary(["a", "b"], ["a"], 10)).toEqual({
      count: 1,
      limit: 100,
      includesOtherPages: false,
      otherPagesExist: true,
      atLimit: false,
      overLimit: false,
    });
    expect(bulkSelectionSummary(["a", "b"], ["a", "b"], 2)).toMatchObject({
      includesOtherPages: false,
      otherPagesExist: false,
      atLimit: false,
    });
    const hundred = Array.from({ length: 100 }, (_, index) => `id-${index}`);
    expect(bulkSelectionSummary(hundred, hundred, 200)).toMatchObject({
      count: 100,
      atLimit: true,
      otherPagesExist: true,
      overLimit: false,
    });
    const over = Array.from({ length: 101 }, (_, index) => `id-${index}`);
    expect(bulkSelectionSummary(over, over, 200)).toMatchObject({
      count: 101,
      atLimit: false,
      overLimit: true,
    });
  });
});

describe("service detail tab URL state", () => {
  it("parses supported tabs and falls back to overview", () => {
    expect(parseServiceDetailTab("checks")).toBe("checks");
    expect(parseServiceDetailTab("jobs")).toBe("jobs");
    expect(parseServiceDetailTab("bogus")).toBe("overview");
    expect(parseServiceDetailTab(undefined)).toBe("overview");
  });

  it("builds canonical links and omits the default tab", () => {
    expect(serviceDetailTabHref("svc-1", "overview")).toBe("/services/svc-1");
    expect(serviceDetailTabHref("svc-1", "checks")).toBe("/services/svc-1?tab=checks");
    expect(serviceDetailTabHref("svc 1", "jobs")).toBe("/services/svc%201?tab=jobs");
  });
});
