import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db";
import { createServer } from "@/lib/db/repositories/servers";
import {
  setServiceState,
  updateServiceCheck,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import type { ServiceCandidate } from "@/lib/domain/service";
import type { GitConfig } from "@/lib/domain/service-config";
import { getServiceDetail } from "@/lib/views/service-detail";
import { listServerServicesPage } from "@/lib/views/server-detail";
import {
  prepareBulkApply,
  type BulkPreviewPayload,
  type BulkServiceDetail,
} from "@/lib/views/service-selection";
import { createTestDb } from "../../helpers/db";

const databases: Database[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.$client.close();
  }
});

function gitConfig(repoPath: string): GitConfig {
  return {
    repoPath,
    branch: "main",
    remote: "origin",
    buildCommand: "npm run build",
    restartCommand: "sudo -n systemctl restart 'api.service'",
    restartKind: "systemd",
    systemdUnit: "api.service",
    composeProject: null,
  };
}

function candidate(repoPath: string): ServiceCandidate {
  return {
    type: "git",
    name: repoPath.split("/").at(-1) ?? repoPath,
    identifier: repoPath,
    path: repoPath,
    config: gitConfig(repoPath),
  };
}

function preview(): BulkPreviewPayload {
  return {
    preview: [],
    commandPlanHash: "a".repeat(64),
    serviceUpdatedAt: 1_000,
    warnings: [],
  };
}

describe("prepareBulkApply service detail", () => {
  it("uses the latest check for per-item last success and dirty/diverged risks", async () => {
    const db = createTestDb();
    databases.push(db);
    const server = createServer(db, {
      name: "vps-1",
      host: "192.0.2.50",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: `SHA256:${"a".repeat(43)}`,
    });

    const dirty = setServiceState(
      db,
      upsertDiscoveredService(db, server.id, candidate("/srv/dirty"), 1_000).service.id,
      "enabled",
    );
    const diverged = setServiceState(
      db,
      upsertDiscoveredService(db, server.id, candidate("/srv/diverged"), 1_000).service.id,
      "enabled",
    );
    const latestClean = setServiceState(
      db,
      upsertDiscoveredService(db, server.id, candidate("/srv/clean"), 1_000).service.id,
      "enabled",
    );
    const never = setServiceState(
      db,
      upsertDiscoveredService(db, server.id, candidate("/srv/never"), 1_000).service.id,
      "enabled",
    );

    updateServiceCheck(
      db,
      dirty.id,
      {
        status: "update_available",
        currentVersion: "a",
        availableVersion: "b",
        updateAvailable: true,
        details: { dirty: true, ahead: 0, behind: 2 },
      },
      2_000,
    );
    updateServiceCheck(
      db,
      diverged.id,
      {
        status: "update_available",
        currentVersion: "a",
        availableVersion: "b",
        updateAvailable: true,
        details: { dirty: false, ahead: 2, behind: 1 },
      },
      3_000,
    );
    updateServiceCheck(
      db,
      latestClean.id,
      {
        status: "update_available",
        currentVersion: "a",
        availableVersion: "b",
        updateAvailable: true,
        details: { dirty: true, ahead: 2, behind: 1 },
      },
      3_000,
    );
    updateServiceCheck(
      db,
      latestClean.id,
      {
        status: "ok",
        currentVersion: "a",
        availableVersion: null,
        updateAvailable: false,
        details: { dirty: false, ahead: 0, behind: 0 },
      },
      3_500,
    );
    updateServiceCheck(
      db,
      latestClean.id,
      {
        status: "ok",
        currentVersion: "a",
        availableVersion: null,
        updateAvailable: false,
        details: { dirty: false, ahead: 0, behind: 0 },
      },
      4_000,
    );

    const rows = listServerServicesPage(db, server.id, {
      state: "all",
      type: "all",
      sort: "name",
      order: "asc",
      page: 1,
      pageSize: 50,
    }).services;

    const loadDetail = async (id: string): Promise<BulkServiceDetail> => {
      const detail = await getServiceDetail(db, id);
      return {
        lastSuccessfulCheckAt: detail.lastSuccessfulCheckAt,
        risks: detail.risks,
        eligibility: detail.eligibility,
      };
    };
    const prepared = await prepareBulkApply(rows, "vps-1", loadDetail, async () => preview());
    const byId = Object.fromEntries(prepared.items.map((item) => [item.id, item]));

    expect(byId[dirty.id]).toMatchObject({
      lastSuccessfulCheckAt: 2_000,
      eligible: true,
    });
    expect(byId[dirty.id]?.risks.map((risk) => risk.code)).toEqual(["dirty", "noRollback"]);

    expect(byId[diverged.id]).toMatchObject({
      lastSuccessfulCheckAt: 3_000,
      eligible: true,
    });
    expect(byId[diverged.id]?.risks.map((risk) => risk.code)).toEqual(["diverged", "noRollback"]);

    // A clean latest check must suppress dirty/diverged risks from history.
    expect(byId[latestClean.id]).toMatchObject({
      lastSuccessfulCheckAt: 4_000,
      eligible: true,
    });
    expect(byId[latestClean.id]?.risks.map((risk) => risk.code)).toEqual(["noRollback"]);

    // No checks stays honest: no successful timestamp, only the unconditional risk.
    expect(byId[never.id]).toMatchObject({
      lastSuccessfulCheckAt: null,
      eligible: true,
    });
    expect(byId[never.id]?.risks.map((risk) => risk.code)).toEqual(["noRollback"]);
  });

  it("uses server detail eligibility so an empty plan is ineligible before submission", async () => {
    const db = createTestDb();
    databases.push(db);
    const server = createServer(db, {
      name: "vps-1",
      host: "192.0.2.51",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: `SHA256:${"a".repeat(43)}`,
    });
    const restartless: ServiceCandidate = {
      type: "git",
      name: "empty",
      identifier: "/srv/empty",
      path: "/srv/empty",
      config: {
        ...gitConfig("/srv/empty"),
        restartCommand: null,
        restartKind: null,
        systemdUnit: null,
      },
    };
    const service = setServiceState(
      db,
      upsertDiscoveredService(db, server.id, restartless, 1_000).service.id,
      "enabled",
    );
    let previewCalls = 0;
    const detail = await getServiceDetail(db, service.id);

    const prepared = await prepareBulkApply(
      [
        {
          id: service.id,
          serverId: server.id,
          type: "git",
          name: service.name,
          identifier: service.identifier,
          path: service.path,
          state: "enabled",
          previousState: null,
          status: "unknown",
          currentVersion: null,
          availableVersion: null,
          updateAvailable: false,
          lastCheckedAt: null,
          lastAppliedAt: null,
          lastError: null,
          createdAt: 1_000,
          updatedAt: 1_000,
        },
      ],
      "vps-1",
      async () => ({
        lastSuccessfulCheckAt: detail.lastSuccessfulCheckAt,
        risks: detail.risks,
        eligibility: detail.eligibility,
      }),
      async () => {
        previewCalls += 1;
        return preview();
      },
    );

    expect(detail.eligibility).toMatchObject({
      eligible: false,
      reasonKey: "serviceDetail.apply.reason.emptyPlan",
    });

    expect(prepared.items[0]).toMatchObject({
      eligible: false,
      reasonKey: "serviceDetail.apply.reason.emptyPlan",
      preview: null,
    });
    expect(prepared.request.confirmations).toEqual([]);
    expect(previewCalls).toBe(0);
  });
});
