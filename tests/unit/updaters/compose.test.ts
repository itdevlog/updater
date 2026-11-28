import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { ComposeConfig } from "@/lib/domain/service-config";
import type { Service } from "@/lib/domain/service";
import { UpdaterError } from "@/lib/errors";
import { previewCompose } from "@/lib/updaters/compose";
import { strategyFor } from "@/lib/updaters";
import type { ImageCheck } from "@/lib/updaters/docker";

import { fakeCtx, type FakeCommandSpec } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../../fixtures/${name}`, import.meta.url)), "utf8");
}

const multiArch = fixture("docker-manifest-multi-arch.json");

function composeService(config: Partial<ComposeConfig> = {}): Service {
  const merged: ComposeConfig = {
    projectName: "demo",
    workdir: "/srv/a b",
    configFiles: ["/srv/a b/compose.yml"],
    buildServices: [],
    ...config,
  };

  return {
    id: "service-compose",
    serverId: "server-1",
    type: "compose",
    name: "demo",
    identifier: "demo",
    path: merged.workdir,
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

function imagesOf(result: { details: Record<string, unknown> }): ImageCheck[] {
  return result.details.images as ImageCheck[];
}

function buildsOf(result: { details: Record<string, unknown> }) {
  return result.details.buildServices as Array<{
    service: string;
    status: string;
    behind: number | null;
    repo: boolean;
    error?: string;
  }>;
}

const CONFIG_COMMAND = /docker compose .* config --format json/;
const ARCH_COMMAND = /docker info --format/;
const LOCAL_DIGEST_COMMAND = /docker image inspect/;
const REMOTE_DIGEST_COMMAND = /docker manifest inspect/;
const GIT_FETCH_COMMAND = /git -C .* fetch/;
const GIT_STATUS_COMMAND = /git -C .* status/;

function imageOkCommands(image = "nginx:1.25"): FakeCommandSpec[] {
  return [
    [CONFIG_COMMAND, { stdout: JSON.stringify({ services: { web: { image } } }) }],
    [ARCH_COMMAND, { stdout: "amd64\n" }],
    [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify([`${image}@sha256:amd64digest`]) }],
    [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
  ];
}

describe("compose check strategy", () => {
  it("detects an available image update (brief example)", async () => {
    const service = composeService({
      projectName: "demo",
      workdir: "/srv/a b",
      configFiles: ["/srv/a b/compose.yml"],
      buildServices: [],
    });

    const result = await strategyFor(service).check(
      fakeCtx({
        commands: [
          [
            CONFIG_COMMAND,
            { stdout: JSON.stringify({ services: { web: { image: "nginx:1.25" } } }) },
          ],
          [ARCH_COMMAND, { stdout: "amd64\n" }],
          [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify(["nginx@sha256:old"]) }],
          [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
        ],
      }),
      service,
    );

    expect(result.status).toBe("update_available");
    expect(imagesOf(result)[0]?.remoteDigest).toBe("sha256:amd64digest");
    expect(result.updateAvailable).toBe(true);
  });

  it("builds the exact quoted compose config command", async () => {
    const service = composeService();
    const ctx = fakeCtx({ commands: imageOkCommands() });

    await strategyFor(service).check(ctx, service);

    expect(ctx.commands[0]).toBe(
      "docker compose -p 'demo' -f '/srv/a b/compose.yml' --project-directory '/srv/a b' config --format json",
    );
  });

  it("omits -p when the project name is null instead of inventing one", async () => {
    const service = composeService({ projectName: null as unknown as string });
    const ctx = fakeCtx({ commands: imageOkCommands() });

    await strategyFor(service).check(ctx, service);

    expect(ctx.commands[0]).toBe(
      "docker compose -f '/srv/a b/compose.yml' --project-directory '/srv/a b' config --format json",
    );
    expect(ctx.commands[0]).not.toContain("-p ");
  });

  it("selects the manifest for the server architecture", async () => {
    const service = composeService();
    const ctx = fakeCtx({
      commands: [
        [
          CONFIG_COMMAND,
          { stdout: JSON.stringify({ services: { web: { image: "nginx:1.25" } } }) },
        ],
        [ARCH_COMMAND, { stdout: "arm64\n" }],
        [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify(["nginx@sha256:old"]) }],
        [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
      ],
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(imagesOf(result)[0]?.remoteDigest).toBe("sha256:arm64digest");
    expect(result.status).toBe("update_available");
  });

  it("returns ok when every image is current", async () => {
    const service = composeService();
    const ctx = fakeCtx({ commands: [...imageOkCommands()] });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("ok");
    expect(result.updateAvailable).toBe(false);
    expect(imagesOf(result)[0]?.status).toBe("ok");
  });

  it("returns unknown, never ok, when a registry lookup fails", async () => {
    const service = composeService();
    const ctx = fakeCtx({
      commands: [
        [
          CONFIG_COMMAND,
          { stdout: JSON.stringify({ services: { web: { image: "nginx:1.25" } } }) },
        ],
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify(["nginx@sha256:old"]) }],
        [REMOTE_DIGEST_COMMAND, { code: 1, stderr: "registry unreachable" }],
      ],
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(imagesOf(result)[0]?.status).toBe("unknown");
  });

  it("detects git-behind updates for build services", async () => {
    const service = composeService({ buildServices: ["web"] });
    const ctx = fakeCtx({
      commands: [
        [
          CONFIG_COMMAND,
          {
            stdout: JSON.stringify({
              services: { web: { image: "app:1", build: { context: "." } } },
            }),
          },
        ],
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify(["app@sha256:amd64digest"]) }],
        [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
        [GIT_FETCH_COMMAND, { code: 0 }],
        [GIT_STATUS_COMMAND, { stdout: "## main...origin/main [behind 3]\n" }],
      ],
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("update_available");
    expect(buildsOf(result)[0]).toMatchObject({
      service: "web",
      status: "update_available",
      behind: 3,
      repo: true,
    });
    expect(
      ctx.commands.some((command) => command.includes("git -C '/srv/a b' fetch --prune")),
    ).toBe(true);
  });

  it("does not report an update when the build workdir is not a git repository", async () => {
    const service = composeService({ buildServices: ["web"] });
    const ctx = fakeCtx({
      commands: [
        [
          CONFIG_COMMAND,
          {
            stdout: JSON.stringify({
              services: { web: { image: "app:1", build: { context: "." } } },
            }),
          },
        ],
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify(["app@sha256:amd64digest"]) }],
        [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
        [GIT_FETCH_COMMAND, { code: 128, stderr: "fatal: not a git repository" }],
      ],
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("ok");
    expect(buildsOf(result)[0]).toMatchObject({ service: "web", repo: false, behind: null });
  });

  it("returns unknown when the build service git status cannot be read", async () => {
    const service = composeService({ buildServices: ["web"] });
    const ctx = fakeCtx({
      commands: [
        [
          CONFIG_COMMAND,
          {
            stdout: JSON.stringify({
              services: { web: { image: "app:1", build: { context: "." } } },
            }),
          },
        ],
        [ARCH_COMMAND, { stdout: "amd64\n" }],
        [LOCAL_DIGEST_COMMAND, { stdout: JSON.stringify(["app@sha256:amd64digest"]) }],
        [REMOTE_DIGEST_COMMAND, { stdout: multiArch }],
        [GIT_FETCH_COMMAND, { code: 0 }],
        [GIT_STATUS_COMMAND, { code: 128, stderr: "fatal: unable to read repository" }],
      ],
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(buildsOf(result)[0]?.status).toBe("unknown");
  });

  it("reports COMPOSE_CONFIG_FAILED when compose config cannot be read", async () => {
    const service = composeService();
    const ctx = fakeCtx({
      commands: [[CONFIG_COMMAND, { code: 1, stderr: "no such file or directory" }]],
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("error");
    expect(result.updateAvailable).toBe(false);
    expect(result.errorCode).toBe("COMPOSE_CONFIG_FAILED");
    expect(result.errorMessage).toContain("no such file or directory");
  });

  it("returns ok when the project has no images and no build services", async () => {
    const service = composeService();
    const ctx = fakeCtx({
      commands: [[CONFIG_COMMAND, { stdout: JSON.stringify({ services: {} }) }]],
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("ok");
    expect(imagesOf(result)).toEqual([]);
  });

  it("rejects apply with APPLY_NOT_SUPPORTED until Task 14", async () => {
    const service = composeService();

    await expect(
      strategyFor(service).apply(fakeCtx(), service, new FakeLogSink()),
    ).rejects.toMatchObject({ code: "APPLY_NOT_SUPPORTED" });
  });
});

describe("previewCompose", () => {
  it("returns exact quoted commands with -p, -f and --project-directory", () => {
    const service = composeService();
    if (service.type !== "compose") {
      throw new Error("expected compose service");
    }

    const preview = previewCompose(service);
    const base =
      "docker compose -p 'demo' -f '/srv/a b/compose.yml' --project-directory '/srv/a b'";

    expect(preview.map((item) => item.command)).toEqual([
      `${base} pull`,
      `${base} up -d`,
      `${base} ps --format json`,
    ]);
    expect(preview.every((item) => item.label.trim() !== "")).toBe(true);
  });

  it("includes git and build steps for build services", () => {
    const service = composeService({ buildServices: ["web"] });
    if (service.type !== "compose") {
      throw new Error("expected compose service");
    }

    const preview = previewCompose(service);
    const base =
      "docker compose -p 'demo' -f '/srv/a b/compose.yml' --project-directory '/srv/a b'";

    expect(preview.map((item) => item.command)).toEqual([
      "git -C '/srv/a b' status --porcelain=v1",
      "git -C '/srv/a b' pull --ff-only",
      `${base} pull`,
      `${base} build`,
      `${base} up -d`,
      `${base} ps --format json`,
    ]);
  });
});

describe("strategyFor", () => {
  it("throws NOT_IMPLEMENTED for service types handled by Task 11", () => {
    const service = {
      ...composeService(),
      type: "git",
      config: {
        repoPath: "/srv/repo",
        branch: "main",
        remote: null,
        buildCommand: null,
        restartCommand: null,
        restartKind: null,
        systemdUnit: null,
        composeProject: null,
      },
    } as unknown as Service;

    expect(() => strategyFor(service)).toThrow(UpdaterError);
    try {
      strategyFor(service);
    } catch (error) {
      expect(error).toMatchObject({ code: "NOT_IMPLEMENTED" });
    }
  });
});
