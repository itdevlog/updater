import { describe, expect, it } from "vitest";

import { createJob, finishJob } from "@/lib/db/repositories/jobs";
import { replacePackageUpdates } from "@/lib/db/repositories/packages";
import {
  createServer,
  setServerFingerprint,
  updateServerDiscovery,
} from "@/lib/db/repositories/servers";
import { setServiceState, upsertDiscoveredService } from "@/lib/db/repositories/services";
import { getServerDetail } from "@/lib/views/server-detail";
import { createTestDb } from "../../helpers/db";

describe("getServerDetail", () => {
  it("partitions services into managed and discovered and loads packages, jobs and the fingerprint", async () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "alpha",
      host: "192.0.2.40",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:server-detail",
    });
    const other = createServer(db, {
      name: "beta",
      host: "192.0.2.41",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:other",
    });
    updateServerDiscovery(db, server.id, {
      osName: "Debian GNU/Linux",
      osVersion: "12",
      dockerVersion: "27.0.0",
      composeVersion: "2.29.0",
      aptAvailable: true,
    });

    const enabled = upsertDiscoveredService(
      db,
      server.id,
      {
        type: "systemd",
        name: "app.service",
        identifier: "app.service",
        path: null,
        config: { unit: "app.service", repoPath: null, updateCommand: null },
      },
      1_000,
    ).service;
    setServiceState(db, enabled.id, "enabled");

    const disabled = upsertDiscoveredService(
      db,
      server.id,
      {
        type: "git",
        name: "api",
        identifier: "/srv/api",
        path: "/srv/api",
        config: {
          repoPath: "/srv/api",
          branch: "main",
          remote: "origin",
          buildCommand: "npm ci && npm run build",
          restartCommand: null,
          restartKind: "systemd",
          systemdUnit: "api.service",
          composeProject: null,
        },
      },
      1_000,
    ).service;
    setServiceState(db, disabled.id, "disabled");

    const discovered = upsertDiscoveredService(
      db,
      server.id,
      {
        type: "container",
        name: "redis",
        identifier: "redis",
        path: null,
        config: { containerName: "redis", image: "redis:7" },
      },
      1_000,
    ).service;

    const missing = upsertDiscoveredService(
      db,
      server.id,
      {
        type: "compose",
        name: "shop",
        identifier: "shop",
        path: "/srv/shop",
        config: {
          projectName: "shop",
          configFiles: ["/srv/shop/compose.yaml"],
          workdir: "/srv/shop",
          buildServices: [],
        },
      },
      1_000,
    ).service;
    setServiceState(db, missing.id, "missing");

    replacePackageUpdates(
      db,
      server.id,
      [
        { package: "zlib1g", currentVersion: "1:1.2.13", newVersion: "1:1.2.13-1" },
        {
          package: "curl",
          currentVersion: "8.5.0",
          newVersion: "8.6.0",
          isSecurity: true,
        },
      ],
      2_000,
    );

    const scan = createJob(db, { kind: "scan", serverId: server.id, createdBy: "user" });
    finishJob(db, scan.id, { status: "succeeded", finishedAt: 3_000 });
    createJob(db, { kind: "check", serverId: other.id });

    const detail = await getServerDetail(db, server.id);

    expect(detail).not.toBeNull();
    if (detail === null) {
      return;
    }

    expect(detail.server.id).toBe(server.id);
    expect(detail.fingerprint).toBe("SHA256:server-detail");
    expect(detail.services.map((service) => service.state)).toContain("enabled");
    expect(detail.services.some((service) => service.state === "discovered")).toBe(false);
    expect(detail.found.every((service) => service.state === "discovered")).toBe(true);
    expect(detail.found.map((service) => service.id)).toEqual([discovered.id]);
    expect(detail.packages.map((row) => row.package)).toEqual(["curl", "zlib1g"]);
    expect(detail.packages[0]?.package).toBe("curl");
    expect(detail.jobs).toHaveLength(1);
    expect(detail.jobs[0]?.id).toBe(scan.id);
  });

  it("returns null for an unknown server", async () => {
    const db = createTestDb();

    await expect(getServerDetail(db, "missing")).resolves.toBeNull();
  });

  it("uses the confirmed fingerprint stored on the server row", async () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "gamma",
      host: "192.0.2.42",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: null,
    });
    setServerFingerprint(db, server.id, "SHA256:confirmed");

    const detail = await getServerDetail(db, server.id);

    expect(detail?.fingerprint).toBe("SHA256:confirmed");
  });
});
