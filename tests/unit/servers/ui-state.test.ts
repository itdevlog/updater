import { describe, expect, it } from "vitest";
import type { ServerDto } from "@/lib/servers/types";
import { serverAfterPatchConfirm, upsertServer } from "@/lib/servers/ui-state";

const CONFIRMED = `SHA256:${"a".repeat(43)}`;

function server(overrides: Partial<ServerDto> = {}): ServerDto {
  return {
    id: "server-1",
    name: "web",
    host: "old.example",
    port: 22,
    username: "root",
    keyFile: "id_ed25519",
    authMethod: "key",
    hasPassword: false,
    hostKeyFingerprint: CONFIRMED,
    tags: ["prod"],
    osName: null,
    osVersion: null,
    dockerVersion: null,
    composeVersion: null,
    systemdAvailable: false,
    aptAvailable: false,
    status: "unknown",
    lastSeenAt: null,
    lastError: null,
    packagesCheckedAt: null,
    rebootRequired: false,
    lastCheckAt: null,
    lastAptCheckAt: null,
    lastSuccessfulCheckAt: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("upsertServer", () => {
  it("replaces an existing row by id and inserts new rows in name order", () => {
    const first = server({ id: "a", name: "alpha" });
    const second = server({ id: "b", name: "beta" });
    const renamed = server({ id: "a", name: "aardvark", tags: ["eu"] });

    expect(upsertServer([second, first], renamed)).toEqual([second, renamed]);
    expect(upsertServer([first], second)).toEqual([first, second]);
  });
});

describe("serverAfterPatchConfirm", () => {
  it("keeps the patched unconfirmed identity when a following confirm fails", () => {
    const oldConfirmed = server({ host: "old.example", port: 22, hostKeyFingerprint: CONFIRMED });
    const patched = server({
      host: "new.example",
      port: 2222,
      hostKeyFingerprint: null,
      updatedAt: 2,
    });

    // The identity PATCH succeeds and is reflected immediately.
    let visible = upsertServer([oldConfirmed], patched);
    expect(visible[0]).toMatchObject({
      host: "new.example",
      port: 2222,
      hostKeyFingerprint: null,
    });

    // The follow-up confirm fails; no stale confirmed row may return.
    const afterFailure = serverAfterPatchConfirm({ patched, confirm: "failed" });
    visible = upsertServer(visible, afterFailure);

    expect(visible).toHaveLength(1);
    expect(visible[0]).toMatchObject({
      host: "new.example",
      port: 2222,
      hostKeyFingerprint: null,
    });
    expect(visible[0]).not.toMatchObject({
      host: "old.example",
      hostKeyFingerprint: CONFIRMED,
    });
  });

  it("applies the confirmed server only after a successful confirm", () => {
    const patched = server({ host: "new.example", hostKeyFingerprint: null });
    const confirmed = server({
      host: "new.example",
      hostKeyFingerprint: `SHA256:${"b".repeat(43)}`,
      updatedAt: 3,
    });

    expect(serverAfterPatchConfirm({ patched, confirm: "confirmed", confirmed })).toBe(confirmed);
  });

  it("returns the patched server while confirmation is still pending", () => {
    const patched = server({ host: "new.example", hostKeyFingerprint: null });

    expect(serverAfterPatchConfirm({ patched, confirm: "pending" })).toBe(patched);
  });
});
