import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { ContainerConfig } from "@/lib/domain/service-config";
import type { Service } from "@/lib/domain/service";
import { UpdaterError } from "@/lib/errors";
import { strategyFor } from "@/lib/updaters";
import { previewContainer } from "@/lib/updaters/container";

import { fakeCtx, type FakeCommandSpec } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../../fixtures/${name}`, import.meta.url)), "utf8");
}

const multiArch = fixture("docker-manifest-multi-arch.json");

function containerService(config: Partial<ContainerConfig> = {}): Service {
  const merged: ContainerConfig = {
    containerName: "db",
    image: "postgres:16",
    ...config,
  };

  return {
    id: "service-container",
    serverId: "server-1",
    type: "container",
    name: merged.containerName,
    identifier: merged.containerName,
    path: null,
    config: merged,
    state: "enabled",
    status: "unknown",
    currentVersion: null,
    availableVersion: null,
    updateAvailable: false,
    lastCheckedAt: null,
    lastAppliedAt: null,
    lastError: null,
    createdAt: 0,
    updatedAt: 0,
  } as Service;
}

const LOCAL_DIGEST = /docker image inspect --format/;
const REMOTE_DIGEST = /docker manifest inspect --verbose/;
const ARCH = /docker info --format/;

function digestCommands(local: string[]): FakeCommandSpec[] {
  return [
    [LOCAL_DIGEST, { stdout: JSON.stringify(local) }],
    [REMOTE_DIGEST, { stdout: multiArch }],
  ];
}

describe("container check strategy", () => {
  it("reports an available digest update with quoted commands (brief image)", async () => {
    const container = containerService({ containerName: "db", image: "postgres:16" });
    const ctx = fakeCtx({ commands: digestCommands(["postgres@sha256:old"]) });

    const result = await strategyFor(container).check(ctx, container);

    expect(result.status).toBe("update_available");
    expect(result.updateAvailable).toBe(true);
    expect(result.currentVersion).toBe("sha256:old");
    expect(result.availableVersion).toBe("sha256:amd64digest");
    expect(result.details).toMatchObject({
      containerName: "db",
      image: "postgres:16",
      arch: "amd64",
      localDigests: ["sha256:old"],
      remoteDigest: "sha256:amd64digest",
    });
    expect(ctx.commands).toEqual([
      "docker image inspect --format '{{json .RepoDigests}} {{.Id}}' 'postgres:16'",
      "docker manifest inspect --verbose 'postgres:16'",
    ]);
  });

  it("returns ok when the local and remote digests match", async () => {
    const container = containerService();
    const ctx = fakeCtx({ commands: digestCommands(["postgres@sha256:amd64digest"]) });

    const result = await strategyFor(container).check(ctx, container);

    expect(result.status).toBe("ok");
    expect(result.updateAvailable).toBe(false);
    expect(result.currentVersion).toBe("sha256:amd64digest");
    expect(result.availableVersion).toBe("sha256:amd64digest");
  });

  it("returns ok for a multi-arch pull when the local config digest matches the platform config digest", async () => {
    const container = containerService();
    const ctx = fakeCtx({
      commands: [
        [LOCAL_DIGEST, { stdout: `["postgres@sha256:indexdigest"] sha256:amd64config` }],
        [REMOTE_DIGEST, { stdout: multiArch }],
      ],
    });

    const result = await strategyFor(container).check(ctx, container);

    expect(result.status).toBe("ok");
    expect(result.updateAvailable).toBe(false);
    expect(result.currentVersion).toBe("sha256:indexdigest");
    expect(result.availableVersion).toBe("sha256:amd64digest");
  });

  it("selects the manifest for the server architecture from ctx.arch", async () => {
    const container = containerService({ image: "postgres:16" });
    const ctx = fakeCtx({
      arch: "aarch64",
      commands: digestCommands(["postgres@sha256:old"]),
    });

    const result = await strategyFor(container).check(ctx, container);

    expect(result.details.arch).toBe("arm64");
    expect(result.availableVersion).toBe("sha256:arm64digest");
    expect(ctx.commands.some((command) => ARCH.test(command))).toBe(false);
  });

  it("falls back to docker info when the context has no architecture", async () => {
    const container = containerService();
    const ctx = fakeCtx({
      arch: "",
      commands: [[ARCH, { stdout: "amd64\n" }], ...digestCommands(["postgres@sha256:old"])],
    });

    const result = await strategyFor(container).check(ctx, container);

    expect(result.details.arch).toBe("amd64");
    expect(ctx.commands[0]).toBe("docker info --format '{{.Architecture}}'");
  });

  it("returns unknown, never ok, when the registry lookup fails", async () => {
    const container = containerService();
    const ctx = fakeCtx({
      commands: [
        [LOCAL_DIGEST, { stdout: JSON.stringify(["postgres@sha256:old"]) }],
        [REMOTE_DIGEST, { code: 1, stderr: "registry unreachable" }],
      ],
    });

    const result = await strategyFor(container).check(ctx, container);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.availableVersion).toBeNull();
    expect(result.details.error).toContain("registry");
  });

  it("returns unknown when the local image is missing", async () => {
    const container = containerService();
    const ctx = fakeCtx({
      commands: [[LOCAL_DIGEST, { code: 1, stderr: "No such image: postgres:16" }]],
    });

    const result = await strategyFor(container).check(ctx, container);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.currentVersion).toBeNull();
  });

  it("quotes image names with shell metacharacters", async () => {
    const image = "registry.local/app:1; touch /tmp/pwn";
    const container = containerService({ image });
    const ctx = fakeCtx({ commands: digestCommands([`${image}@sha256:old`]) });

    await strategyFor(container).check(ctx, container);

    expect(ctx.commands[0]).toContain("'registry.local/app:1; touch /tmp/pwn'");
  });

  it("rejects an empty image before running commands", async () => {
    const container = containerService({ image: "   " });
    const ctx = fakeCtx();

    await expect(strategyFor(container).check(ctx, container)).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    expect(ctx.commands).toEqual([]);
  });

  it("returns the container strategy, never returns preview commands, and forbids apply", async () => {
    const container = containerService();

    expect(strategyFor(container).type).toBe("container");
    if (container.type !== "container") {
      throw new Error("expected a container service");
    }
    expect(previewContainer(container)).toEqual([]);
    await expect(
      strategyFor(container).apply(fakeCtx(), container, new FakeLogSink()),
    ).rejects.toMatchObject({ code: "APPLY_NOT_SUPPORTED" });
  });

  it("previewContainer returns an empty list for monitoring-only containers", () => {
    const container = containerService();
    if (container.type !== "container") {
      throw new Error("expected a container service");
    }

    expect(() => previewContainer(container)).not.toThrow(UpdaterError);
    expect(previewContainer(container)).toEqual([]);
  });
});
