import { describe, expect, it } from "vitest";
import { createServer } from "@/lib/db/repositories/servers";
import {
  getServiceRow,
  setServiceState,
  updateServiceCheck,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import { createTestDb } from "../../helpers/db";

function setup() {
  const database = createTestDb();
  const server = createServer(database, {
    name: "error-server",
    host: "192.0.2.77",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: `SHA256:${"c".repeat(43)}`,
  });
  const discovered = upsertDiscoveredService(
    database,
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
  const service = setServiceState(database, discovered.id, "enabled");

  return { database, service };
}

describe("updateServiceCheck lastError", () => {
  it("keeps an unknown status but persists its error reason", () => {
    const { database, service } = setup();

    updateServiceCheck(
      database,
      service.id,
      {
        status: "unknown",
        currentVersion: null,
        availableVersion: null,
        updateAvailable: false,
        details: {},
        errorCode: "COMMAND_FAILED",
        errorMessage: "remote manifest could not be resolved",
      },
      2_000,
    );

    expect(getServiceRow(database, service.id)).toMatchObject({
      status: "unknown",
      lastError: "remote manifest could not be resolved",
    });
  });

  it("persists an error code when no message is supplied", () => {
    const { database, service } = setup();

    updateServiceCheck(
      database,
      service.id,
      {
        status: "error",
        currentVersion: null,
        availableVersion: null,
        updateAvailable: false,
        details: {},
        errorCode: "GIT_DIVERGED",
      },
      2_000,
    );

    expect(getServiceRow(database, service.id)).toMatchObject({
      status: "error",
      lastError: "GIT_DIVERGED",
    });
  });

  it("clears a previous error on a clean check", () => {
    const { database, service } = setup();
    updateServiceCheck(
      database,
      service.id,
      {
        status: "error",
        currentVersion: null,
        availableVersion: null,
        updateAvailable: false,
        details: {},
        errorMessage: "failed",
      },
      2_000,
    );

    updateServiceCheck(
      database,
      service.id,
      {
        status: "ok",
        currentVersion: "abc",
        availableVersion: "abc",
        updateAvailable: false,
        details: {},
      },
      3_000,
    );

    expect(getServiceRow(database, service.id)?.lastError).toBeNull();
  });
});
