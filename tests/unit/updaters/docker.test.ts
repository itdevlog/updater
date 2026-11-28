import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { getLocalDigests, getRemoteDigest, inspectImages } from "@/lib/updaters/docker";

import { fakeCtx } from "../../helpers/fake-executor";

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../../fixtures/${name}`, import.meta.url)), "utf8");
}

const multiArch = fixture("docker-manifest-multi-arch.json");

const LOCAL_DIGEST_COMMAND = /docker image inspect --format/;
const REMOTE_DIGEST_COMMAND = /docker manifest inspect --verbose/;
const ARCH_COMMAND = /docker info --format/;

describe("getLocalDigests", () => {
  it("parses RepoDigests and quotes the server-derived image", async () => {
    const ctx = fakeCtx({
      commands: [
        [
          LOCAL_DIGEST_COMMAND,
          { stdout: JSON.stringify(["nginx@sha256:old", "mirror/nginx@sha256:old"]) },
        ],
      ],
    });

    await expect(getLocalDigests(ctx, "nginx:1.25")).resolves.toEqual(["sha256:old"]);
    expect(ctx.commands).toEqual([
      "docker image inspect --format '{{json .RepoDigests}}' 'nginx:1.25'",
    ]);
  });

  it("reports a missing local image as COMMAND_FAILED", async () => {
    const ctx = fakeCtx({
      commands: [[LOCAL_DIGEST_COMMAND, { code: 1, stderr: "Error: No such image: nginx:1.25" }]],
    });

    await expect(getLocalDigests(ctx, "nginx:1.25")).rejects.toMatchObject({
      code: "COMMAND_FAILED",
    });
  });
});

describe("getRemoteDigest", () => {
  it("selects the manifest for the requested architecture", async () => {
    const ctx = fakeCtx({
      commands: [[REMOTE_DIGEST_COMMAND, { stdout: multiArch }]],
    });

    await expect(getRemoteDigest(ctx, "nginx:1.25", "amd64")).resolves.toBe("sha256:amd64digest");
    expect(ctx.commands).toEqual(["docker manifest inspect --verbose 'nginx:1.25'"]);
  });

  it("returns null when the architecture is absent from a multi-arch manifest", async () => {
    const ctx = fakeCtx({
      commands: [[REMOTE_DIGEST_COMMAND, { stdout: multiArch }]],
    });

    await expect(getRemoteDigest(ctx, "nginx:1.25", "s390x")).resolves.toBeNull();
  });

  it("raises COMMAND_FAILED when the registry is unavailable", async () => {
    const ctx = fakeCtx({
      commands: [
        [
          REMOTE_DIGEST_COMMAND,
          { code: 1, stderr: "no such manifest: nginx:1.25 (registry unreachable)" },
        ],
      ],
    });

    await expect(getRemoteDigest(ctx, "nginx:1.25", "amd64")).rejects.toMatchObject({
      code: "COMMAND_FAILED",
    });
  });
});

describe("inspectImages", () => {
  it("marks an update when the local digest differs from the remote digest", async () => {
    const ctx = fakeCtx({
      commands: [
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify(["nginx@sha256:old"]) }],
        [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
      ],
    });

    const result = await inspectImages(ctx, ["nginx:1.25"]);

    expect(result.status).toBe("update_available");
    expect(result.arch).toBe("amd64");
    expect(result.images[0]).toMatchObject({
      image: "nginx:1.25",
      localDigests: ["sha256:old"],
      remoteDigest: "sha256:amd64digest",
      updateAvailable: true,
      status: "update_available",
    });
  });

  it("reports ok when the digests match", async () => {
    const ctx = fakeCtx({
      commands: [
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify(["nginx@sha256:amd64digest"]) }],
        [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
      ],
    });

    const result = await inspectImages(ctx, ["nginx:1.25"]);

    expect(result.status).toBe("ok");
    expect(result.images[0]?.updateAvailable).toBe(false);
  });

  it("reports ok for a multi-arch pull whose RepoDigests is the index digest but config digest matches", async () => {
    const ctx = fakeCtx({
      commands: [
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [
          LOCAL_DIGEST_COMMAND,
          { stdout: `["nginx@sha256:indexdigest"] sha256:amd64config` },
        ],
        [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
      ],
    });

    const result = await inspectImages(ctx, ["nginx:1.25"]);

    expect(result.status).toBe("ok");
    expect(result.images[0]).toMatchObject({
      image: "nginx:1.25",
      localDigests: ["sha256:indexdigest"],
      remoteDigest: "sha256:amd64digest",
      updateAvailable: false,
      status: "ok",
    });
  });

  it("keeps update_available when neither the repo digest nor the config digest match", async () => {
    const ctx = fakeCtx({
      commands: [
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [
          LOCAL_DIGEST_COMMAND,
          { stdout: `["nginx@sha256:indexdigest"] sha256:oldconfig` },
        ],
        [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
      ],
    });

    const result = await inspectImages(ctx, ["nginx:1.25"]);

    expect(result.status).toBe("update_available");
    expect(result.images[0]?.updateAvailable).toBe(true);
  });

  it("uses the server architecture from docker info and normalizes x86_64", async () => {
    const ctx = fakeCtx({
      commands: [
        [ARCH_COMMAND, { stdout: "x86_64\n" }],
        [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify(["nginx@sha256:old"]) }],
        [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
      ],
    });

    const result = await inspectImages(ctx, ["nginx:1.25"]);

    expect(result.arch).toBe("amd64");
    expect(result.images[0]?.remoteDigest).toBe("sha256:amd64digest");
  });

  it("does not run docker info when an architecture is supplied", async () => {
    const ctx = fakeCtx({
      commands: [
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify(["nginx@sha256:old"]) }],
        [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
      ],
    });

    const result = await inspectImages(ctx, ["nginx:1.25"], "arm64");

    expect(result.images[0]?.remoteDigest).toBe("sha256:arm64digest");
    expect(ctx.commands.some((command) => command.includes("docker info"))).toBe(false);
  });

  it("returns unknown, never ok, when the registry command fails", async () => {
    const ctx = fakeCtx({
      commands: [
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify(["nginx@sha256:old"]) }],
        [REMOTE_DIGEST_COMMAND, { code: 1, stderr: "registry unreachable" }],
      ],
    });

    const result = await inspectImages(ctx, ["nginx:1.25"]);

    expect(result.status).toBe("unknown");
    expect(result.images[0]).toMatchObject({
      remoteDigest: null,
      updateAvailable: false,
      status: "unknown",
    });
    expect(result.images[0]?.error).toContain("registry");
  });

  it("returns unknown when the local image is missing", async () => {
    const ctx = fakeCtx({
      commands: [
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [LOCAL_DIGEST_COMMAND, { code: 1, stderr: "No such image" }],
      ],
    });

    const result = await inspectImages(ctx, ["nginx:1.25"]);

    expect(result.status).toBe("unknown");
    expect(result.images[0]?.status).toBe("unknown");
  });

  it("returns unknown when the local image has no repo digests", async () => {
    const ctx = fakeCtx({
      commands: [
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [LOCAL_DIGEST_COMMAND, { stdout: "[]" }],
      ],
    });

    const result = await inspectImages(ctx, ["nginx:1.25"]);

    expect(result.status).toBe("unknown");
    expect(result.images[0]?.remoteDigest).toBeNull();
  });

  it("returns unknown when the platform is absent from the manifest", async () => {
    const ctx = fakeCtx({
      commands: [
        [ARCH_COMMAND, { stdout: "s390x\n" }],
        [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify(["nginx@sha256:old"]) }],
        [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
      ],
    });

    const result = await inspectImages(ctx, ["nginx:1.25"]);

    expect(result.status).toBe("unknown");
    expect(result.images[0]?.remoteDigest).toBeNull();
    expect(result.images[0]?.updateAvailable).toBe(false);
  });

  it("returns unknown when the architecture cannot be detected", async () => {
    const ctx = fakeCtx({
      commands: [[ARCH_COMMAND, { code: 1, stderr: "docker daemon unavailable" }]],
    });

    const result = await inspectImages(ctx, ["nginx:1.25"]);

    expect(result.status).toBe("unknown");
    expect(result.arch).toBeNull();
    expect(result.images[0]?.status).toBe("unknown");
  });

  it("aggregates multiple images deterministically and deduplicates images", async () => {
    const ctx = fakeCtx({
      commands: [
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [
          /docker image inspect --format .*'nginx:1\.25'/,
          { stdout: JSON.stringify(["nginx@sha256:old"]) },
        ],
        [
          /docker image inspect --format .*'postgres:16'/,
          { stdout: JSON.stringify(["postgres@sha256:amd64digest"]) },
        ],
        [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
      ],
    });

    const result = await inspectImages(ctx, ["nginx:1.25", "postgres:16", "nginx:1.25"]);

    expect(result.images.map((image) => image.image)).toEqual(["nginx:1.25", "postgres:16"]);
    expect(result.status).toBe("update_available");
    expect(
      ctx.commands.filter((command) => command.startsWith("docker image inspect")),
    ).toHaveLength(2);
  });

  it("returns ok without running commands when there are no images", async () => {
    const ctx = fakeCtx();

    const result = await inspectImages(ctx, []);

    expect(result).toEqual({ status: "ok", arch: null, images: [] });
    expect(ctx.commands).toEqual([]);
  });
});
