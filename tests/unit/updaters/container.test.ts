import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { previewFromPlan } from "@/lib/domain/command-plan";
import type { ContainerConfig } from "@/lib/domain/service-config";
import type { ServiceOfType } from "@/lib/domain/service";
import { strategyFor } from "@/lib/updaters";
import { fakeCtx } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";

function fixture(name: string): string {
  return readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8");
}

const MANIFEST_INDEX = fixture("docker/manifest-index.json");
const INDEX_DIGEST = `sha256:${"5".repeat(64)}`;
const PLATFORM_DIGEST = `sha256:${"6".repeat(64)}`;
const PLATFORM_MEDIA = "application/vnd.oci.image.manifest.v1+json";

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

      return new Response(
        options.platform
          ? JSON.stringify({ schemaVersion: 2, mediaType: PLATFORM_MEDIA })
          : MANIFEST_INDEX,
        {
          status: 200,
          headers: {
            "content-type": options.platform
              ? PLATFORM_MEDIA
              : "application/vnd.docker.distribution.manifest.list.v2+json",
            "docker-content-digest": options.platform ? PLATFORM_DIGEST : INDEX_DIGEST,
          },
        },
      );
    }),
  );
}

function containerService(overrides: Partial<ContainerConfig> = {}): ServiceOfType<"container"> {
  const config: ContainerConfig = {
    containerName: "db",
    image: "postgres:16",
    ...overrides,
  };

  return {
    id: "svc_container",
    serverId: "srv_1",
    type: "container",
    name: config.containerName,
    identifier: config.containerName,
    path: null,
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

function containerCtx(
  options: {
    local?: string;
    localCode?: number;
    remote?: string;
    remoteCode?: number;
  } = {},
) {
  return fakeCtx({
    commands: [
      [
        /docker image inspect .*'postgres:16'/,
        {
          code: options.localCode ?? 0,
          stdout: options.local ?? JSON.stringify(["postgres@sha256:old"]),
          stderr: options.localCode === undefined ? "" : "no such image",
        },
      ],
    ],
  });
}

describe("container check", () => {
  it("reports update_available when the explicit index digest differs from RepoDigests", async () => {
    stubRegistry();
    const service = containerService();
    const ctx = containerCtx();

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("update_available");
    expect(result.updateAvailable).toBe(true);
    expect(result.currentVersion).toBe("sha256:old");
    expect(result.availableVersion).toBe(INDEX_DIGEST);
    expect(result.details).toMatchObject({
      containerName: "db",
      image: "postgres:16",
      localDigest: "sha256:old",
      remoteDigest: INDEX_DIGEST,
      remoteKind: "index",
      status: "update_available",
    });
    expect(ctx.commands.some((command) => command.includes("'postgres:16'"))).toBe(true);
  });

  it("reports ok when the comparable index digest is already local", async () => {
    stubRegistry();
    const service = containerService();
    const ctx = containerCtx({
      local: JSON.stringify(["postgres@sha256:old", `postgres@${INDEX_DIGEST}`]),
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("ok");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({ status: "ok", remoteKind: "index" });
  });

  it("never compares a platform-specific digest and stays unknown", async () => {
    stubRegistry({ platform: true });
    const service = containerService();
    const ctx = containerCtx({
      local: JSON.stringify([`postgres@${PLATFORM_DIGEST}`]),
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.availableVersion).toBeNull();
    expect(result.details).toMatchObject({
      status: "unknown",
      remoteDigest: PLATFORM_DIGEST,
      remoteKind: "platform",
    });
  });

  it("treats a pinned image as unknown without comparing anything", async () => {
    const service = containerService({ image: "postgres@sha256:indexdigest" });
    const ctx = fakeCtx({});

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({
      status: "unknown",
      remoteDigest: null,
      remoteKind: null,
    });
    expect(ctx.commands).toEqual([]);
  });

  it("returns unknown for registry failures and missing local images", async () => {
    const service = containerService();

    stubRegistry({ status: 500 });
    const registry = await strategyFor(service).check(containerCtx({}), service);
    expect(registry.status).toBe("unknown");
    expect(registry.updateAvailable).toBe(false);

    stubRegistry();
    const missing = await strategyFor(service).check(containerCtx({ localCode: 1 }), service);
    expect(missing.status).toBe("unknown");
    expect(missing.updateAvailable).toBe(false);
  });
});

describe("container plan and apply", () => {
  it("has an empty monitoring-only plan and always rejects apply before any command", async () => {
    const service = containerService();
    const strategy = strategyFor(service);
    const plan = strategy.buildPlan(service);
    const ctx = fakeCtx({});

    expect(plan).toEqual({ version: 1, steps: [] });
    expect(strategy.preview(service)).toEqual(previewFromPlan(plan));

    await expect(strategy.apply(ctx, service, new FakeLogSink(), plan)).rejects.toMatchObject({
      code: "APPLY_NOT_SUPPORTED",
    });
    expect(ctx.commands).toEqual([]);
  });
});
