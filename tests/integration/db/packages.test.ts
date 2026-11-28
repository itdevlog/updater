import { describe, expect, it } from "vitest";

import {
  listPackageUpdates,
  replacePackageUpdates,
  updatePackageCheckTimes,
} from "@/lib/db/repositories/packages";
import { createServer, getServer } from "@/lib/db/repositories/servers";

import { createTestDb } from "../../helpers/db";

function createTestServer(db: ReturnType<typeof createTestDb>, index: number) {
  return createServer(db, {
    name: `server-${index}`,
    host: `198.51.100.${index + 1}`,
    username: "root",
    keyFile: "id_ed25519",
  });
}

describe("packages repository", () => {
  it("replaces the package update set for a server", () => {
    const db = createTestDb();
    const server = createTestServer(db, 0);

    const inserted = replacePackageUpdates(
      db,
      server.id,
      [
        { package: "nginx", currentVersion: "1.24.0", newVersion: "1.26.0" },
        {
          package: "curl",
          currentVersion: "8.5.0",
          newVersion: "8.6.0",
          isSecurity: true,
        },
      ],
      1000,
    );

    expect(inserted).toHaveLength(2);
    expect(inserted[0]?.isSecurity).toBe(false);
    expect(inserted[1]?.isSecurity).toBe(true);

    const rows = listPackageUpdates(db, server.id);
    expect(rows.map((row) => row.package)).toEqual(["curl", "nginx"]);
    expect(rows[0]).toMatchObject({
      serverId: server.id,
      package: "curl",
      currentVersion: "8.5.0",
      newVersion: "8.6.0",
      isSecurity: true,
      checkedAt: 1000,
    });

    replacePackageUpdates(
      db,
      server.id,
      [{ package: "openssl", currentVersion: "3.0.0", newVersion: "3.0.1", isSecurity: true }],
      2000,
    );

    expect(listPackageUpdates(db, server.id)).toHaveLength(1);
    expect(listPackageUpdates(db, server.id)[0]).toMatchObject({
      package: "openssl",
      checkedAt: 2000,
    });
  });

  it("replaces only the target server's packages", () => {
    const db = createTestDb();
    const first = createTestServer(db, 0);
    const second = createTestServer(db, 1);

    replacePackageUpdates(
      db,
      first.id,
      [{ package: "nginx", currentVersion: "1.24.0", newVersion: "1.26.0" }],
      1000,
    );
    replacePackageUpdates(
      db,
      second.id,
      [{ package: "bash", currentVersion: "5.2.0", newVersion: "5.2.1" }],
      1000,
    );

    replacePackageUpdates(db, first.id, [], 2000);

    expect(listPackageUpdates(db, first.id)).toEqual([]);
    expect(listPackageUpdates(db, second.id).map((row) => row.package)).toEqual(["bash"]);
  });

  it("rolls back the replacement when an insert fails", () => {
    const db = createTestDb();
    const server = createTestServer(db, 0);

    replacePackageUpdates(
      db,
      server.id,
      [{ package: "nginx", currentVersion: "1.24.0", newVersion: "1.26.0" }],
      1000,
    );

    expect(() =>
      replacePackageUpdates(
        db,
        server.id,
        [
          { package: "dup", currentVersion: "1", newVersion: "2" },
          { package: "dup", currentVersion: "1", newVersion: "2" },
        ],
        2000,
      ),
    ).toThrow();

    expect(listPackageUpdates(db, server.id).map((row) => row.package)).toEqual(["nginx"]);
  });

  it("updates package and apt check times independently", () => {
    const db = createTestDb();
    const server = createTestServer(db, 0);

    updatePackageCheckTimes(db, server.id, { packagesCheckedAt: 111 });
    expect(getServer(db, server.id)?.packagesCheckedAt).toBe(111);
    expect(getServer(db, server.id)?.lastAptCheckAt).toBeNull();

    updatePackageCheckTimes(db, server.id, { lastAptCheckAt: 222 });
    expect(getServer(db, server.id)?.packagesCheckedAt).toBe(111);
    expect(getServer(db, server.id)?.lastAptCheckAt).toBe(222);

    updatePackageCheckTimes(db, server.id, { packagesCheckedAt: null, lastAptCheckAt: null });
    expect(getServer(db, server.id)?.packagesCheckedAt).toBeNull();
    expect(getServer(db, server.id)?.lastAptCheckAt).toBeNull();
  });
});
