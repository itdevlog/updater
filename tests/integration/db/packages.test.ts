import { nanoid } from "nanoid";
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db";
import {
  listPackageUpdates,
  replacePackageUpdates,
  updatePackageCheckTimes,
} from "@/lib/db/repositories/packages";
import { createServer, getServer, setServerCheckTimes } from "@/lib/db/repositories/servers";
import { createTestDb } from "../../helpers/db";

const PACKAGES = [
  { package: "curl", currentVersion: "8.5.0", newVersion: "8.6.0", isSecurity: false },
  { package: "openssl", currentVersion: "3.0.0", newVersion: "3.0.1", isSecurity: true },
];

describe("package updates repository", () => {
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
    });
    return { db, server };
  }

  it("replaces the whole package snapshot with the supplied checkedAt", () => {
    const { db, server } = setup();

    const rows = replacePackageUpdates(db, server.id, PACKAGES, 1000);

    expect(rows).toHaveLength(2);
    expect(listPackageUpdates(db, server.id)).toEqual([
      expect.objectContaining({
        serverId: server.id,
        package: "curl",
        currentVersion: "8.5.0",
        newVersion: "8.6.0",
        isSecurity: false,
        checkedAt: 1000,
      }),
      expect.objectContaining({
        serverId: server.id,
        package: "openssl",
        currentVersion: "3.0.0",
        newVersion: "3.0.1",
        isSecurity: true,
        checkedAt: 1000,
      }),
    ]);
  });

  it("removes stale packages and applies the new snapshot timestamp", () => {
    const { db, server } = setup();
    replacePackageUpdates(db, server.id, PACKAGES, 1000);

    replacePackageUpdates(
      db,
      server.id,
      [{ package: "curl", currentVersion: "8.5.0", newVersion: "8.7.0", isSecurity: true }],
      2000,
    );

    expect(listPackageUpdates(db, server.id)).toEqual([
      expect.objectContaining({
        package: "curl",
        newVersion: "8.7.0",
        isSecurity: true,
        checkedAt: 2000,
      }),
    ]);
  });

  it("clears a server snapshot when the new snapshot is empty", () => {
    const { db, server } = setup();
    replacePackageUpdates(db, server.id, PACKAGES, 1000);

    expect(replacePackageUpdates(db, server.id, [], 2000)).toEqual([]);
    expect(listPackageUpdates(db, server.id)).toEqual([]);
  });

  it("keeps one row per package and returns an empty list for another server", () => {
    const { db, server } = setup();
    const other = createServer(db, {
      name: "vps-2",
      host: "192.0.2.11",
      username: "root",
      keyFile: "id_ed25519",
    });

    replacePackageUpdates(
      db,
      server.id,
      [
        { package: "curl", currentVersion: "1", newVersion: "2", isSecurity: false },
        { package: "curl", currentVersion: "1", newVersion: "3", isSecurity: true },
      ],
      1000,
    );

    expect(listPackageUpdates(db, server.id)).toEqual([
      expect.objectContaining({ package: "curl", newVersion: "3", isSecurity: true }),
    ]);
    expect(listPackageUpdates(db, other.id)).toEqual([]);
  });

  it("rejects a snapshot for a server that does not exist", () => {
    const { db } = setup();

    expect(() => replacePackageUpdates(db, nanoid(), PACKAGES, 1000)).toThrow();
  });

  it("updates package check times without touching unrelated attempt timestamps", () => {
    const { db, server } = setup();
    setServerCheckTimes(db, server.id, {
      lastCheckAt: 100,
      lastSuccessfulCheckAt: 90,
    });

    const updated = updatePackageCheckTimes(db, server.id, {
      packagesCheckedAt: 1000,
      lastAptCheckAt: 1100,
    });

    expect(updated).toMatchObject({
      packagesCheckedAt: 1000,
      lastAptCheckAt: 1100,
      lastCheckAt: 100,
      lastSuccessfulCheckAt: 90,
    });
    expect(getServer(db, server.id)).toMatchObject({
      packagesCheckedAt: 1000,
      lastAptCheckAt: 1100,
    });

    const attemptOnly = updatePackageCheckTimes(db, server.id, { lastAptCheckAt: 1200 });
    expect(attemptOnly).toMatchObject({
      packagesCheckedAt: 1000,
      lastAptCheckAt: 1200,
      lastCheckAt: 100,
    });
  });

  it("throws NOT_FOUND when updating check times for a missing server", () => {
    const { db } = setup();

    expect(() => updatePackageCheckTimes(db, nanoid(), { packagesCheckedAt: 1000 })).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });
});
