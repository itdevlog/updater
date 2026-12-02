import { describe, expect, it } from "vitest";
import {
  authMethodLabelKey,
  initialServerAuthState,
  serverAuthFormError,
  serverAuthPayload,
  serverIdentityCredentialConflict,
} from "@/lib/servers/auth-form";
import type { ServerDto } from "@/lib/servers/types";
import en from "@/messages/en.json";
import ru from "@/messages/ru.json";

function server(overrides: Partial<ServerDto> = {}): ServerDto {
  return {
    id: "server-1",
    name: "web",
    host: "192.0.2.10",
    port: 22,
    username: "root",
    keyFile: "id_ed25519",
    authMethod: "key",
    hasPassword: false,
    hostKeyFingerprint: `SHA256:${"a".repeat(43)}`,
    tags: [],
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

function padded(bytes: number): string {
  return "a".repeat(bytes);
}

describe("server auth form helpers", () => {
  it("starts in key mode for a new server and never pre-fills a password", () => {
    expect(initialServerAuthState(null)).toEqual({ authMethod: "key", password: "" });
    expect(initialServerAuthState(server({ authMethod: "password", hasPassword: true }))).toEqual({
      authMethod: "password",
      password: "",
    });
  });

  it("requires a password for new password servers and key-to-password switches", () => {
    expect(
      serverAuthFormError({ server: null, authMethod: "password", keyFile: "", password: "" }),
    ).toBe("servers.form.passwordRequired");
    expect(
      serverAuthFormError({
        server: server({ authMethod: "key", hasPassword: false }),
        authMethod: "password",
        keyFile: "id_ed25519",
        password: "",
      }),
    ).toBe("servers.form.passwordRequired");
  });

  it("allows a blank password when an existing password is kept", () => {
    expect(
      serverAuthFormError({
        server: server({ keyFile: null, authMethod: "password", hasPassword: true }),
        authMethod: "password",
        keyFile: "",
        password: "",
      }),
    ).toBeNull();
  });

  it("still requires a key in key mode and validates password size and NUL", () => {
    expect(
      serverAuthFormError({ server: null, authMethod: "key", keyFile: "", password: "" }),
    ).toBe("servers.form.noKeys");
    expect(
      serverAuthFormError({
        server: null,
        authMethod: "password",
        keyFile: "",
        password: padded(1024),
      }),
    ).toBeNull();
    expect(
      serverAuthFormError({
        server: null,
        authMethod: "password",
        keyFile: "",
        password: padded(1025),
      }),
    ).toBe("servers.form.passwordTooLong");
    expect(
      serverAuthFormError({
        server: null,
        authMethod: "password",
        keyFile: "",
        password: "nul\0inside",
      }),
    ).toBe("servers.form.passwordInvalid");
  });

  it("omits a blank password so edit keeps the stored credential", () => {
    expect(serverAuthPayload({ authMethod: "password", keyFile: "ignored", password: "" })).toEqual(
      { authMethod: "password" },
    );
    expect(
      serverAuthPayload({ authMethod: "password", keyFile: "ignored", password: "new secret" }),
    ).toEqual({ authMethod: "password", password: "new secret" });
    expect(
      serverAuthPayload({ authMethod: "key", keyFile: "id_ed25519", password: "secret" }),
    ).toEqual({ authMethod: "key", keyFile: "id_ed25519" });
  });

  it("blocks combining an identity change with a credential change", () => {
    const existing = server({ authMethod: "key", keyFile: "id_ed25519", hasPassword: false });

    expect(
      serverIdentityCredentialConflict({
        server: existing,
        identityChanged: true,
        authMethod: "password",
        keyFile: "id_ed25519",
        password: "new-password",
      }),
    ).toBe("servers.form.identityCredentialConflict");
    expect(
      serverIdentityCredentialConflict({
        server: existing,
        identityChanged: true,
        authMethod: "key",
        keyFile: "id_ed25519_2",
        password: "",
      }),
    ).toBe("servers.form.identityCredentialConflict");
    expect(
      serverIdentityCredentialConflict({
        server: existing,
        identityChanged: true,
        authMethod: "key",
        keyFile: "id_ed25519",
        password: "",
      }),
    ).toBeNull();
    expect(
      serverIdentityCredentialConflict({
        server: existing,
        identityChanged: false,
        authMethod: "password",
        keyFile: "id_ed25519",
        password: "new-password",
      }),
    ).toBeNull();
  });

  it("localizes both auth methods in RU and EN", () => {
    for (const method of ["key", "password"] as const) {
      const key = authMethodLabelKey(method);
      expect(en).toHaveProperty(key);
      expect(ru).toHaveProperty(key);
    }
    expect(authMethodLabelKey("key")).toBe("servers.auth.key");
    expect(authMethodLabelKey("password")).toBe("servers.auth.password");
  });
});
