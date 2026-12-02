import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { previewFromPlan, hashCommandPlan } from "@/lib/domain/command-plan";
import type { ComposeConfig } from "@/lib/domain/service-config";
import type { ServiceOfType } from "@/lib/domain/service";
import { previewCompose, strategyFor } from "@/lib/updaters";
import { fakeCtx } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";

function fixture(name: string): string {
  return readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8");
}

const MANIFEST_INDEX = fixture("docker/manifest-index.json");
const INDEX_DIGEST = `sha256:${"3".repeat(64)}`;
const PLATFORM_DIGEST = `sha256:${"4".repeat(64)}`;
const PLATFORM_MEDIA = "application/vnd.docker.distribution.manifest.v2+json";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubRegistry(options: { status?: number; platform?: boolean } = {}): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      if (options.status !== undefined && options.status !== 200) {
        return new Response("registry unavailable", { status: options.status });
      }

      const headers = new Headers({
        "content-type": options.platform
          ? PLATFORM_MEDIA
          : "application/vnd.docker.distribution.manifest.list.v2+json",
        "docker-content-digest": options.platform ? PLATFORM_DIGEST : INDEX_DIGEST,
      });
      const body = options.platform
        ? JSON.stringify({ schemaVersion: 2, mediaType: PLATFORM_MEDIA })
        : MANIFEST_INDEX;

      return new Response(body, { status: 200, headers });
    }),
  );
}

function composeService(config: ComposeConfig): ServiceOfType<"compose"> {
  return {
    id: "svc_compose",
    serverId: "srv_1",
    type: "compose",
    name: "demo",
    identifier: `compose:${config.projectName}`,
    path: config.workdir,
    config,
    state: "enabled",
    previousState: null,
    status: "unknown",
    currentVersion: null,
    availableVersion: null,
    updateAvailable: false,
    lastCheckedAt: null,
    lastAppliedAt: null,
    lastError: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

const SERVICE = composeService({
  projectName: "demo",
  workdir: "/srv/a b",
  configFiles: ["/srv/a b/compose.yml"],
  buildServices: [],
});

function checkCtx(overrides: {
  config?: string;
  configCode?: number;
  arch?: string;
  infoCode?: number;
  local?: string;
  localCode?: number;
  remote?: string;
  remoteCode?: number;
  gitStatus?: string;
  gitStatusCode?: number;
  gitBehind?: string;
  gitBehindCode?: number;
  gitFetchCode?: number;
}) {
  return fakeCtx({
    commands: [
      [
        /docker compose .* config --format json/,
        {
          code: overrides.configCode ?? 0,
          stdout:
            overrides.config ?? JSON.stringify({ services: { web: { image: "nginx:1.25" } } }),
          stderr: overrides.configCode === undefined ? "" : "compose config failed",
        },
      ],
      [
        /docker info --format/,
        {
          code: overrides.infoCode ?? 0,
          stdout: overrides.infoCode === undefined ? (overrides.arch ?? "amd64") : "",
        },
      ],
      [
        /docker image inspect/,
        {
          code: overrides.localCode ?? 0,
          stdout: overrides.local ?? JSON.stringify(["nginx@sha256:old"]),
          stderr: overrides.localCode === undefined ? "" : "no such image",
        },
      ],
      [
        /git -C .* fetch/,
        {
          code: overrides.gitFetchCode ?? 0,
          stderr: overrides.gitFetchCode === undefined ? "" : "fetch failed",
        },
      ],
      [
        /git -C .* status/,
        {
          code: overrides.gitStatusCode ?? 0,
          stdout: overrides.gitStatus ?? "## main...origin/main\n",
          stderr: overrides.gitStatusCode === undefined ? "" : "status failed",
        },
      ],
      [
        /git -C .* rev-list/,
        {
          code: overrides.gitBehindCode ?? 0,
          stdout: overrides.gitBehind ?? "0\t0\n",
          stderr: overrides.gitBehindCode === undefined ? "" : "no upstream",
        },
      ],
    ],
  });
}

describe("compose check", () => {
  it("checks compose images through config, docker info, image inspect and registry digest", async () => {
    stubRegistry();
    const ctx = checkCtx({});

    const result = await strategyFor(SERVICE).check(ctx, SERVICE);

    expect(result.status).toBe("update_available");
    expect(result.updateAvailable).toBe(true);
    expect(result.currentVersion).toBeNull();
    expect(result.availableVersion).toBeNull();
    expect(result.details).toMatchObject({
      arch: "amd64",
      images: [
        {
          image: "nginx:1.25",
          status: "update_available",
          localDigest: "sha256:old",
          remoteDigest: INDEX_DIGEST,
          remoteKind: "index",
        },
      ],
    });

    const configCommand = ctx.commands.find((command) => command.includes("config --format json"));
    expect(configCommand).toBe(
      "LC_ALL=C docker compose -p 'demo' -f '/srv/a b/compose.yml' --project-directory '/srv/a b' config --format json",
    );
  });

  it("returns unknown rather than ok for registry and architecture failures", async () => {
    stubRegistry({ status: 500 });
    const registry = await strategyFor(SERVICE).check(checkCtx({}), SERVICE);
    expect(registry.status).toBe("unknown");
    expect(registry.details).toMatchObject({ images: [{ status: "unknown" }] });

    stubRegistry({ platform: true });
    const platformOnly = await strategyFor(SERVICE).check(
      checkCtx({
        local: JSON.stringify([`nginx@${PLATFORM_DIGEST}`]),
      }),
      SERVICE,
    );
    expect(platformOnly.status).toBe("unknown");
    expect(platformOnly.details).toMatchObject({
      images: [{ status: "unknown", remoteKind: "platform" }],
    });

    stubRegistry();
    const unknownArch = await strategyFor(SERVICE).check(checkCtx({ arch: "unknown" }), SERVICE);
    expect(unknownArch.status).toBe("unknown");
  });

  it("returns ok when every comparable index digest is already local", async () => {
    stubRegistry();
    const result = await strategyFor(SERVICE).check(
      checkCtx({ local: JSON.stringify([`nginx@${INDEX_DIGEST}`]) }),
      SERVICE,
    );

    expect(result.status).toBe("ok");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({ images: [{ status: "ok" }] });
  });

  it("checks the workdir git-behind state for compose build services", async () => {
    const service = composeService({
      projectName: "demo",
      workdir: "/srv/demo",
      configFiles: ["/srv/demo/compose.yml"],
      buildServices: ["api"],
    });
    stubRegistry();
    const ctx = checkCtx({
      config: JSON.stringify({
        services: {
          web: { image: "nginx:1.25" },
          api: { build: { context: "." }, image: "demo-api:latest" },
        },
      }),
      local: JSON.stringify([`nginx@${INDEX_DIGEST}`, `demo-api@${INDEX_DIGEST}`]),
      gitBehind: "0\t2\n",
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("update_available");
    expect(result.details).toMatchObject({
      buildServices: [
        {
          name: "api",
          status: "update_available",
          behind: 2,
          dirty: false,
          branch: "main",
        },
      ],
    });
    expect(
      ctx.commands.some((command) => command.includes("git -C '/srv/demo' fetch --prune")),
    ).toBe(true);
    expect(
      ctx.commands.some((command) =>
        command.includes("git -C '/srv/demo' status --porcelain=v1 --branch"),
      ),
    ).toBe(true);
    expect(
      ctx.commands.some((command) =>
        command.includes("git -C '/srv/demo' rev-list --left-right --count HEAD...@{u}"),
      ),
    ).toBe(true);
  });

  it("ignores effective build services that are absent from the stored plan", async () => {
    const service = composeService({
      projectName: "demo",
      workdir: "/srv/demo",
      configFiles: ["/srv/demo/compose.yml"],
      buildServices: [],
    });
    const ctx = checkCtx({
      config: JSON.stringify({ services: { api: { build: { context: "." } } } }),
      gitBehind: "0\t2\n",
    });

    const result = await strategyFor(service).check(ctx, service);
    const plan = strategyFor(service).buildPlan(service);

    expect(result.status).toBe("ok");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({ images: [], buildServices: [] });
    expect(ctx.commands.some((command) => command.includes("git -C"))).toBe(false);
    expect(plan.steps.some((step) => step.command.includes(" build"))).toBe(false);
    expect(plan.steps.some((step) => step.command.includes("git -C"))).toBe(false);
  });

  it("marks build services unknown when their git state cannot be verified", async () => {
    const service = composeService({
      projectName: "demo",
      workdir: "/srv/demo",
      configFiles: ["/srv/demo/compose.yml"],
      buildServices: ["api"],
    });
    const ctx = checkCtx({
      config: JSON.stringify({ services: { api: { build: { context: "." } } } }),
      local: JSON.stringify([]),
      gitStatus: "",
      gitStatusCode: 128,
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.details).toMatchObject({
      buildServices: [{ name: "api", status: "unknown", behind: null, dirty: null }],
    });
  });

  it("reports COMPOSE_CONFIG_FAILED when compose config cannot be read", async () => {
    const result = await strategyFor(SERVICE).check(checkCtx({ configCode: 1 }), SERVICE);

    expect(result.status).toBe("error");
    expect(result.errorCode).toBe("COMPOSE_CONFIG_FAILED");
    expect(result.details).toMatchObject({ images: [] });
  });

  it("reports COMPOSE_CONFIG_FAILED for malformed compose config JSON", async () => {
    const result = await strategyFor(SERVICE).check(checkCtx({ config: "{not json" }), SERVICE);

    expect(result.status).toBe("error");
    expect(result.errorCode).toBe("COMPOSE_CONFIG_FAILED");
  });

  it("returns ok without image commands when the project has no images", async () => {
    const service = composeService({
      projectName: "build-only",
      workdir: "/srv/build",
      configFiles: ["/srv/build/compose.yml"],
      buildServices: [],
    });
    const ctx = checkCtx({
      config: JSON.stringify({ services: { worker: { build: "./worker" } } }),
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("ok");
    expect(result.details).toMatchObject({ images: [] });
    expect(ctx.commands.some((command) => command.includes("docker info"))).toBe(false);
  });
});

describe("compose plan", () => {
  it("delegates preview to previewFromPlan and quotes -p, every -f and --project-directory", () => {
    const service = composeService({
      projectName: "demo's app",
      workdir: "/srv/a b",
      configFiles: ["/srv/a b/compose.yml", "/srv/a b/compose.override.yml"],
      buildServices: [],
    });

    const plan = strategyFor(service).buildPlan(service);
    const preview = strategyFor(service).preview(service);

    expect(preview).toEqual(previewFromPlan(plan));
    expect(plan.version).toBe(1);

    const composeCommands = plan.steps
      .map((step) => step.command)
      .filter((command) => command.includes("docker compose"));
    expect(composeCommands.length).toBeGreaterThan(0);

    for (const command of composeCommands) {
      expect(command).toContain("-p 'demo'\\''s app'");
      expect(command).toContain("-f '/srv/a b/compose.yml'");
      expect(command).toContain("-f '/srv/a b/compose.override.yml'");
      expect(command).toContain("--project-directory '/srv/a b'");
    }
  });

  it("is deterministic and keeps pull before build before up", () => {
    const service = composeService({
      projectName: "demo",
      workdir: "/srv/demo",
      configFiles: ["/srv/demo/compose.yml"],
      buildServices: ["api"],
    });

    const first = previewCompose(service);
    const second = previewCompose(service);

    expect(second).toEqual(first);
    expect(hashCommandPlan(second)).toBe(hashCommandPlan(first));
    expect(previewFromPlan(second)).toEqual(previewFromPlan(first));

    const commands = first.steps.map((step) => step.command);
    const pull = commands.findIndex((command) => command.includes(" pull"));
    const build = commands.findIndex((command) => command.includes(" build"));
    const up = commands.findIndex((command) => command.includes(" up -d"));

    expect(pull).toBeGreaterThanOrEqual(0);
    expect(build).toBeGreaterThan(pull);
    expect(up).toBeGreaterThan(build);
  });

  it("includes the preflight dirty check and git pull only for build services", () => {
    const withoutBuild = strategyFor(SERVICE).buildPlan(SERVICE);
    expect(withoutBuild.steps.some((step) => step.command.includes("git -C"))).toBe(false);

    const withBuild = composeService({
      projectName: "demo",
      workdir: "/srv/demo",
      configFiles: ["/srv/demo/compose.yml"],
      buildServices: ["api"],
    });
    const plan = strategyFor(withBuild).buildPlan(withBuild);

    expect(plan.steps).toContainEqual({
      phase: "preflight",
      command: "git -C '/srv/demo' status --porcelain=v1 --branch",
      mutating: false,
      stopOnFailure: true,
      labelKey: "updates.git.checkDirty",
    });
    expect(plan.steps).toContainEqual({
      phase: "mutate",
      command: "git -C '/srv/demo' pull --ff-only",
      mutating: true,
      stopOnFailure: true,
      labelKey: "updates.git.pull",
    });
    expect(plan.steps.some((step) => step.command === "git -C '/srv/demo' pull --ff-only")).toBe(
      true,
    );
  });

  it("applies the immutable plan without rebuilding it", async () => {
    const ctx = fakeCtx({});
    const plan = strategyFor(SERVICE).buildPlan(SERVICE);

    const result = await strategyFor(SERVICE).apply(ctx, SERVICE, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: true,
      phase: "complete",
      remoteChange: "confirmed",
    });
    expect(ctx.commands).toEqual(plan.steps.map((step) => step.command));
  });
});
