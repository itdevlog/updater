import { describe, expect, it } from "vitest";

import {
  isValidHost,
  serverConfirmSchema,
  serverInputSchema,
  serverPatchSchema,
  serverProbeSchema,
} from "@/lib/validation/server";

const valid = {
  name: "vps-1",
  host: "192.0.2.10",
  port: 22,
  username: "root",
  keyFile: "id_ed25519",
  hostKeyFingerprint: "SHA256:abc",
  tags: ["prod"],
};

describe("isValidHost", () => {
  it("accepts hostnames, localhost and IPv4 addresses", () => {
    for (const host of ["example.com", "vps-1.internal", "localhost", "192.0.2.10", "10.0.0.1"]) {
      expect(isValidHost(host), host).toBe(true);
    }
  });

  it("rejects whitespace, shell metacharacters and malformed hosts", () => {
    for (const host of [
      "",
      "bad host",
      " host",
      "host ",
      "host;rm -rf /",
      "host|cat",
      "host&whoami",
      "$(id)",
      "`id`",
      "host'quote",
      'host"quote',
      "host\nnext",
      "-leading",
      "trailing-",
      ".leading",
      "trailing.",
      "double..dot",
      "999.999.999.999",
      "192.0.2",
      "192.0.2.999",
      `${"a".repeat(64)}.com`,
      `${"a".repeat(250)}.com`,
    ]) {
      expect(isValidHost(host), host).toBe(false);
    }
  });
});

describe("serverInputSchema", () => {
  it("accepts a complete server with a confirmed fingerprint", () => {
    const result = serverInputSchema.safeParse(valid);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toMatchObject({ ...valid, port: 22 });
    }
  });

  it("rejects an invalid host", () => {
    expect(serverInputSchema.safeParse({ ...valid, host: "bad host" }).success).toBe(false);
  });

  it("requires a confirmed host key fingerprint", () => {
    const withoutFingerprint = Object.fromEntries(
      Object.entries(valid).filter(([key]) => key !== "hostKeyFingerprint"),
    );

    expect(serverInputSchema.safeParse(withoutFingerprint).success).toBe(false);
    expect(serverInputSchema.safeParse({ ...valid, hostKeyFingerprint: undefined }).success).toBe(
      false,
    );
    expect(serverInputSchema.safeParse({ ...valid, hostKeyFingerprint: "" }).success).toBe(false);
  });

  it("defaults the port to 22", () => {
    const withoutPort = Object.fromEntries(Object.entries(valid).filter(([key]) => key !== "port"));
    const result = serverInputSchema.safeParse(withoutPort);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.port).toBe(22);
    }
  });

  it("coerces numeric strings for the port", () => {
    const result = serverInputSchema.safeParse({ ...valid, port: "2222" });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.port).toBe(2222);
    }
  });

  it("rejects out-of-range and fractional ports", () => {
    for (const port of [0, 65536, -1, 22.5]) {
      expect(serverInputSchema.safeParse({ ...valid, port }).success, String(port)).toBe(false);
    }
  });

  it("accepts only a bare key filename", () => {
    for (const keyFile of ["../id_ed25519", "/etc/passwd", "nested/id_ed25519", ".", "..", ""]) {
      expect(serverInputSchema.safeParse({ ...valid, keyFile }).success, keyFile).toBe(false);
    }
  });

  it("enforces the name length", () => {
    expect(serverInputSchema.safeParse({ ...valid, name: "" }).success).toBe(false);
    expect(serverInputSchema.safeParse({ ...valid, name: "   " }).success).toBe(false);
    expect(serverInputSchema.safeParse({ ...valid, name: "x".repeat(100) }).success).toBe(true);
    expect(serverInputSchema.safeParse({ ...valid, name: "x".repeat(101) }).success).toBe(false);
  });

  it("limits tags to 20 entries of at most 32 characters each", () => {
    const tags = Array.from({ length: 20 }, (_, index) => `tag-${index}`);
    expect(serverInputSchema.safeParse({ ...valid, tags }).success).toBe(true);
    expect(serverInputSchema.safeParse({ ...valid, tags: [...tags, "one-more"] }).success).toBe(
      false,
    );
    expect(serverInputSchema.safeParse({ ...valid, tags: ["x".repeat(32)] }).success).toBe(true);
    expect(serverInputSchema.safeParse({ ...valid, tags: ["x".repeat(33)] }).success).toBe(false);
    expect(serverInputSchema.safeParse({ ...valid, tags: [""] }).success).toBe(false);
  });

  it("trims and deduplicates tags", () => {
    const result = serverInputSchema.safeParse({ ...valid, tags: [" prod ", "prod", "eu"] });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.tags).toEqual(["prod", "eu"]);
    }
  });

  it("rejects an invalid username", () => {
    for (const username of ["", "root user", "root;id", "-root"]) {
      expect(serverInputSchema.safeParse({ ...valid, username }).success, username).toBe(false);
    }
  });
});

describe("serverPatchSchema", () => {
  it("accepts a partial patch without a fingerprint", () => {
    const result = serverPatchSchema.safeParse({ name: "renamed", tags: ["eu"] });

    expect(result.success).toBe(true);
  });

  it("does not apply create-time defaults to omitted fields", () => {
    const result = serverPatchSchema.safeParse({ name: "renamed" });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ name: "renamed" });
    }
  });

  it("validates changed fields", () => {
    expect(serverPatchSchema.safeParse({ host: "bad host" }).success).toBe(false);
    expect(serverPatchSchema.safeParse({ port: 0 }).success).toBe(false);
    expect(serverPatchSchema.safeParse({ keyFile: "../key" }).success).toBe(false);
  });

  it("does not allow setting the fingerprint through a patch", () => {
    const result = serverPatchSchema.safeParse({
      name: "renamed",
      hostKeyFingerprint: "SHA256:abc",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).not.toHaveProperty("hostKeyFingerprint");
    }
  });
});

describe("serverProbeSchema", () => {
  it("requires connection fields but not a fingerprint", () => {
    expect(
      serverProbeSchema.safeParse({
        host: "192.0.2.10",
        port: 22,
        username: "root",
        keyFile: "id_ed25519",
      }).success,
    ).toBe(true);
    expect(
      serverProbeSchema.safeParse({
        host: "bad host",
        port: 22,
        username: "root",
        keyFile: "id_ed25519",
      }).success,
    ).toBe(false);
  });
});

describe("serverConfirmSchema", () => {
  it("requires a non-empty SHA256 fingerprint", () => {
    expect(serverConfirmSchema.safeParse({ hostKeyFingerprint: "SHA256:abc" }).success).toBe(true);
    expect(serverConfirmSchema.safeParse({ hostKeyFingerprint: "" }).success).toBe(false);
    expect(serverConfirmSchema.safeParse({ hostKeyFingerprint: "md5:abc" }).success).toBe(false);
    expect(serverConfirmSchema.safeParse({}).success).toBe(false);
  });
});
