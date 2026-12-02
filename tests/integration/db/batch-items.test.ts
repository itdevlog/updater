import { describe, expect, it } from "vitest";
import { createTestDb } from "../../helpers/db";
import { listBatchItems, recordBatchItems } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { deleteServiceIfNotEnabled, upsertDiscoveredService } from "@/lib/db/repositories/services";

describe("batch item cleanup", () => {
  it("removes ledger rows when their service is deleted", () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "ledger-server",
      host: "192.0.2.90",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: `SHA256:${"9".repeat(43)}`,
    });
    const service = upsertDiscoveredService(
      db,
      server.id,
      {
        type: "git",
        name: "repo",
        identifier: "/srv/repo",
        path: "/srv/repo",
        config: {
          repoPath: "/srv/repo",
          branch: null,
          remote: null,
          buildCommand: null,
          restartCommand: null,
          restartKind: null,
          systemdUnit: null,
          composeProject: null,
        },
      },
      1_000,
    ).service;

    recordBatchItems(db, "batch-cleanup", [
      { serviceId: service.id, outcome: "created", jobId: null, position: 0 },
    ]);
    expect(listBatchItems(db, "batch-cleanup")).toHaveLength(1);

    expect(deleteServiceIfNotEnabled(db, service.id)).toBe(true);
    expect(listBatchItems(db, "batch-cleanup")).toEqual([]);
  });
});
