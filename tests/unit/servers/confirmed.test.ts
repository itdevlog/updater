import { describe, expect, it } from "vitest";
import { assertServerConfirmed, requireConfirmedFingerprint } from "@/lib/servers/api";

const CONFIRMED = `SHA256:${"c".repeat(43)}`;

describe("requireConfirmedFingerprint", () => {
  it("returns a stored non-empty fingerprint", () => {
    expect(requireConfirmedFingerprint({ hostKeyFingerprint: CONFIRMED })).toBe(CONFIRMED);
  });

  it("rejects null, empty and whitespace-only fingerprints as HOST_KEY_UNCONFIRMED", () => {
    for (const hostKeyFingerprint of [null, "", "   "]) {
      expect(() => requireConfirmedFingerprint({ hostKeyFingerprint })).toThrow(
        expect.objectContaining({ code: "HOST_KEY_UNCONFIRMED" }),
      );
    }
  });
});

describe("assertServerConfirmed", () => {
  it("passes for a confirmed server and narrows the fingerprint", () => {
    const server: { hostKeyFingerprint: string | null } = {
      hostKeyFingerprint: CONFIRMED,
    };

    assertServerConfirmed(server);
    expect(server.hostKeyFingerprint).toBe(CONFIRMED);
  });

  it("throws HOST_KEY_UNCONFIRMED for an unconfirmed server", () => {
    const server: { hostKeyFingerprint: string | null } = { hostKeyFingerprint: null };

    expect(() => assertServerConfirmed(server)).toThrow(
      expect.objectContaining({ code: "HOST_KEY_UNCONFIRMED" }),
    );
  });
});
