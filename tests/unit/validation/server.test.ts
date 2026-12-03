import { describe, expect, it } from "vitest";
import {
  fingerprintSchema,
  serverCreateSchema,
  serverInputSchema,
  serverPatchSchema,
  serverProbeSchema,
} from "@/lib/validation/server";

const VALID_INPUT = {
  name: "prod-1",
  host: "192.0.2.10",
  port: 22,
  username: "deploy",
  keyFile: "id_ed25519",
  tags: ["prod"],
};

function expectFailure(
  schema: { safeParse: (value: unknown) => { success: boolean } },
  value: unknown,
) {
  expect(schema.safeParse(value).success).toBe(false);
}

describe("serverInputSchema", () => {
  it("rejects the brief's host with whitespace", () => {
    expect(
      serverInputSchema.safeParse({
        name: "x",
        host: "bad host",
        port: 22,
        username: "root",
        keyFile: "k",
      }).success,
    ).toBe(false);
  });

  it("accepts hostnames, IPv4 and IPv6 addresses", () => {
    for (const host of ["localhost", "example.test", "192.0.2.10", "2001:db8::1", "[::1]"]) {
      expect(serverInputSchema.safeParse({ ...VALID_INPUT, host }).success).toBe(true);
    }
  });

  it("normalizes bracketed IPv6 to one unbracketed canonical value", () => {
    const bracketed = serverInputSchema.safeParse({ ...VALID_INPUT, host: "[2001:db8::1]" });
    const plain = serverInputSchema.safeParse({ ...VALID_INPUT, host: "2001:db8::1" });

    expect(bracketed.success && bracketed.data.host).toBe("2001:db8::1");
    expect(plain.success && plain.data.host).toBe("2001:db8::1");
    expectFailure(serverInputSchema, { ...VALID_INPUT, host: "[[2001:db8::1]]" });
  });

  it("rejects whitespace, path-like and shell-injection hosts", () => {
    for (const host of [
      "",
      "bad host",
      "bad\thost",
      "bad\nhost",
      "../../etc/passwd",
      "foo/bar",
      "user@host",
      "host;rm -rf /",
      "host`id`",
      "$(id)",
      "host|cat",
      "host&&id",
    ]) {
      expectFailure(serverInputSchema, { ...VALID_INPUT, host });
    }
  });

  it("requires a non-empty name within a bounded length", () => {
    expectFailure(serverInputSchema, { ...VALID_INPUT, name: "" });
    expectFailure(serverInputSchema, { ...VALID_INPUT, name: "   " });
    expectFailure(serverInputSchema, { ...VALID_INPUT, name: "x".repeat(101) });
    expect(serverInputSchema.safeParse({ ...VALID_INPUT, name: "  web-1  " }).success).toBe(true);
  });

  it("accepts only an integer port in 1..65535 and defaults it", () => {
    for (const port of [0, 65_536, -1, 22.5, Number.NaN, "22"]) {
      expectFailure(serverInputSchema, { ...VALID_INPUT, port });
    }

    const withoutPort = { ...VALID_INPUT, port: undefined };
    const parsed = serverInputSchema.safeParse(withoutPort);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.port).toBe(22);
    }
  });

  it("rejects unsafe usernames", () => {
    for (const username of ["", "root user", "root;id", "root@host", "-root", "root\n"]) {
      expectFailure(serverInputSchema, { ...VALID_INPUT, username });
    }
    for (const username of ["root", "deploy-user", "_svc", "deploy.user"]) {
      expect(serverInputSchema.safeParse({ ...VALID_INPUT, username }).success).toBe(true);
    }
  });

  it("accepts only a key file name inside KEYS_DIR, never a path", () => {
    for (const keyFile of [
      "",
      "..",
      ".",
      "../id_ed25519",
      "/etc/passwd",
      "keys/id_ed25519",
      "keys\\id_ed25519",
      "id_ed25519\0",
      "id_ed25519\n",
    ]) {
      expectFailure(serverInputSchema, { ...VALID_INPUT, keyFile });
    }
    for (const keyFile of ["id_ed25519", ".key", "deploy_key.pem", "key-1_2"]) {
      expect(serverInputSchema.safeParse({ ...VALID_INPUT, keyFile }).success).toBe(true);
    }
  });

  it("normalizes tags by trimming and removing duplicates", () => {
    const parsed = serverInputSchema.safeParse({
      ...VALID_INPUT,
      tags: [" prod ", "prod", "eu"],
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.tags).toEqual(["prod", "eu"]);
    }

    expectFailure(serverInputSchema, { ...VALID_INPUT, tags: [""] });
    expectFailure(serverInputSchema, { ...VALID_INPUT, tags: "prod" });
    expectFailure(serverInputSchema, {
      ...VALID_INPUT,
      tags: Array.from({ length: 21 }, (_, index) => `tag-${index}`),
    });
  });

  it("trims name and host and applies empty tags by default", () => {
    const parsed = serverInputSchema.safeParse({
      ...VALID_INPUT,
      name: "  web-1  ",
      host: "  example.test  ",
      tags: undefined,
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.name).toBe("web-1");
      expect(parsed.data.host).toBe("example.test");
      expect(parsed.data.tags).toEqual([]);
    }
  });

  it("rejects unknown fields, including a fingerprint supplied implicitly", () => {
    expectFailure(serverInputSchema, { ...VALID_INPUT, hostKeyFingerprint: "SHA256:abc" });
    expectFailure(serverInputSchema, { ...VALID_INPUT, extra: true });
  });
});

describe("serverPatchSchema", () => {
  it("accepts a partial update", () => {
    for (const patch of [{ name: "renamed" }, { host: "example.test" }, { tags: [] }]) {
      expect(serverPatchSchema.safeParse(patch).success).toBe(true);
    }
  });

  it("requires at least one field", () => {
    expect(serverPatchSchema.safeParse({}).success).toBe(false);
  });

  it("never accepts a fingerprint or an unknown field", () => {
    expectFailure(serverPatchSchema, { hostKeyFingerprint: "SHA256:abc" });
    expectFailure(serverPatchSchema, { name: "x", hostKeyFingerprint: "SHA256:abc" });
    expectFailure(serverPatchSchema, { name: "x", extra: true });
  });

  it("validates the same field constraints as creation", () => {
    expectFailure(serverPatchSchema, { host: "bad host" });
    expectFailure(serverPatchSchema, { port: 0 });
    expectFailure(serverPatchSchema, { keyFile: "/etc/passwd" });
  });
});

describe("server password authentication validation", () => {
  const FINGERPRINT = `SHA256:${"a".repeat(43)}`;
  const CREATE = {
    name: "password-server",
    host: "192.0.2.20",
    port: 22,
    username: "deploy",
    tags: [],
    hostKeyFingerprint: FINGERPRINT,
  };

  it("accepts a password-auth create without a key file", () => {
    const parsed = serverCreateSchema.safeParse({
      ...CREATE,
      authMethod: "password",
      password: "  p@ss word: 你好  ",
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toMatchObject({
        authMethod: "password",
        password: "  p@ss word: 你好  ",
      });
      expect(parsed.data.keyFile).toBeUndefined();
    }
  });

  it("defaults an omitted auth method to key and still requires a key file", () => {
    const parsed = serverCreateSchema.safeParse({ ...CREATE, keyFile: "id_ed25519" });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.authMethod).toBe("key");
    }

    expect(serverCreateSchema.safeParse(CREATE).success).toBe(false);
  });

  it("requires a non-empty password on create and forbids a key file in password mode", () => {
    for (const password of ["", undefined]) {
      expect(
        serverCreateSchema.safeParse({ ...CREATE, authMethod: "password", password }).success,
      ).toBe(false);
    }

    expect(
      serverCreateSchema.safeParse({
        ...CREATE,
        authMethod: "password",
        password: "secret",
        keyFile: "id_ed25519",
      }).success,
    ).toBe(false);
  });

  it("rejects a password on key auth and passwords outside the byte/NUL limits", () => {
    expect(
      serverCreateSchema.safeParse({
        ...CREATE,
        authMethod: "key",
        keyFile: "id_ed25519",
        password: "secret",
      }).success,
    ).toBe(false);

    expect(
      serverCreateSchema.safeParse({
        ...CREATE,
        authMethod: "password",
        password: "a".repeat(1024),
      }).success,
    ).toBe(true);
    expect(
      serverCreateSchema.safeParse({
        ...CREATE,
        authMethod: "password",
        password: "a".repeat(1025),
      }).success,
    ).toBe(false);
    expect(
      serverCreateSchema.safeParse({
        ...CREATE,
        authMethod: "password",
        password: "nul\0inside",
      }).success,
    ).toBe(false);
  });

  it("allows a blank password on PATCH to keep the stored password", () => {
    for (const patch of [
      { authMethod: "password" },
      { authMethod: "password", password: "" },
      { password: "" },
    ]) {
      expect(serverPatchSchema.safeParse(patch).success).toBe(true);
    }
  });

  it("rejects conflicting key/password fields on PATCH", () => {
    expect(
      serverPatchSchema.safeParse({
        authMethod: "password",
        password: "next",
        keyFile: "id_ed25519",
      }).success,
    ).toBe(false);
    expect(
      serverPatchSchema.safeParse({
        authMethod: "key",
        keyFile: "id_ed25519",
        password: "not-allowed",
      }).success,
    ).toBe(false);
  });
});

describe("serverProbeSchema", () => {
  it("requires connection identity but not a private key or display name", () => {
    expect(
      serverProbeSchema.safeParse({ host: "127.0.0.1", port: 22, username: "root" }).success,
    ).toBe(true);
    expect(serverProbeSchema.safeParse({ host: "127.0.0.1", username: "root" }).success).toBe(true);
    expectFailure(serverProbeSchema, { host: "bad host", username: "root" });
    expectFailure(serverProbeSchema, { host: "127.0.0.1", username: "bad user" });
  });
});

describe("fingerprintSchema", () => {
  it("accepts only a full SHA256 fingerprint", () => {
    expect(fingerprintSchema.safeParse(`SHA256:${"a".repeat(43)}`).success).toBe(true);
    for (const value of [
      "SHA256:",
      "SHA256:abc",
      "MD5:abc",
      `sha256:${"a".repeat(43)}`,
      `SHA256:${"a".repeat(42)}`,
      `SHA256:${"a".repeat(44)}`,
      `SHA256:${"a".repeat(42)}=`,
    ]) {
      expectFailure(fingerprintSchema, value);
    }
  });
});
