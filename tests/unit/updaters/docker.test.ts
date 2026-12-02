import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLocalDigests, getRemoteDigest, inspectImages } from "@/lib/updaters/docker";
import { fetchRegistryDigest } from "@/lib/updaters/registry";
import { fakeCtx } from "../../helpers/fake-executor";

function fixture(name: string): string {
  return readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8");
}

const MANIFEST_INDEX = fixture("docker/manifest-index.json");
const INDEX_DIGEST = `sha256:${"1".repeat(64)}`;
const PLATFORM_DIGEST = `sha256:${"2".repeat(64)}`;

function jsonResponse(
  body: string,
  options: {
    status?: number;
    digest?: string | null;
    mediaType?: string;
    headers?: HeadersInit;
  } = {},
): Response {
  const headers = new Headers(options.headers);
  headers.set(
    "content-type",
    options.mediaType ?? "application/vnd.docker.distribution.manifest.list.v2+json",
  );
  if (options.digest !== null) {
    headers.set("docker-content-digest", options.digest ?? INDEX_DIGEST);
  }

  return new Response(body, { status: options.status ?? 200, headers });
}

function stubFetch(handler: (url: string, init: RequestInit) => Promise<Response>): void {
  vi.stubGlobal("fetch", vi.fn(handler));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function localCtx(
  options: {
    arch?: string;
    infoCode?: number;
    local?: string;
    localCode?: number;
  } = {},
) {
  return fakeCtx({
    commands: [
      [
        /docker info --format/,
        {
          code: options.infoCode ?? 0,
          stdout: options.infoCode === undefined ? (options.arch ?? "amd64") : "",
        },
      ],
      [
        /docker image inspect/,
        {
          code: options.localCode ?? 0,
          stdout: options.local ?? JSON.stringify([`nginx@${INDEX_DIGEST}`]),
          stderr: options.localCode === undefined ? "" : "no such image",
        },
      ],
    ],
  });
}

describe("getLocalDigests", () => {
  it("parses RepoDigests from docker image inspect", async () => {
    const ctx = localCtx({
      local: JSON.stringify(["nginx@sha256:old", "nginx@sha256:other"]),
    });

    await expect(getLocalDigests(ctx, "nginx:1.25")).resolves.toEqual([
      "sha256:old",
      "sha256:other",
    ]);
    expect(ctx.commands[0]).toContain("docker image inspect");
    expect(ctx.commands[0]).toContain("'nginx:1.25'");
  });

  it("returns an empty list for a missing image or malformed output", async () => {
    await expect(getLocalDigests(localCtx({ localCode: 1 }), "nginx:1.25")).resolves.toEqual([]);
    await expect(getLocalDigests(localCtx({ local: "{not json" }), "nginx:1.25")).resolves.toEqual(
      [],
    );
  });
});

describe("getRemoteDigest", () => {
  it("reads the real-shaped index digest from the registry header", async () => {
    const calls: string[] = [];
    stubFetch(async (url) => {
      calls.push(String(url));
      return jsonResponse(MANIFEST_INDEX);
    });

    const ctx = localCtx();
    await expect(getRemoteDigest(ctx, "nginx:1.25", "amd64")).resolves.toEqual({
      digest: INDEX_DIGEST,
      kind: "index",
    });

    expect(calls).toEqual(["https://registry-1.docker.io/v2/library/nginx/manifests/1.25"]);
    expect(ctx.commands.some((command) => command.includes("docker manifest inspect"))).toBe(false);
  });

  it("solves an anonymous Docker Hub bearer challenge and retries with the token", async () => {
    const seen: Array<{ url: string; authorization: string | null }> = [];
    let manifestCalls = 0;

    stubFetch(async (url, init) => {
      const headers = new Headers(init.headers);
      seen.push({ url: String(url), authorization: headers.get("authorization") });

      if (String(url).startsWith("https://auth.docker.io/token")) {
        return new Response(JSON.stringify({ token: "test-token" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      manifestCalls += 1;
      if (manifestCalls === 1) {
        return new Response("unauthorized", {
          status: 401,
          headers: {
            "www-authenticate":
              'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/nginx:pull"',
          },
        });
      }

      return jsonResponse(MANIFEST_INDEX);
    });

    await expect(
      getRemoteDigest(localCtx(), "docker.io/library/nginx:1.25", "amd64"),
    ).resolves.toEqual({ digest: INDEX_DIGEST, kind: "index" });

    expect(seen[0].authorization).toBeNull();
    expect(seen[0].url).toBe("https://registry-1.docker.io/v2/library/nginx/manifests/1.25");
    expect(seen[1].url).toContain("https://auth.docker.io/token?");
    expect(seen[1].url).toContain("service=registry.docker.io");
    expect(seen[1].url).toContain("scope=repository%3Alibrary%2Fnginx%3Apull");
    expect(seen[2].authorization).toBe("Bearer test-token");
  });

  it("returns null for a missing or invalid digest header", async () => {
    stubFetch(async () => jsonResponse(MANIFEST_INDEX, { digest: null }));
    await expect(getRemoteDigest(localCtx(), "nginx:1.25", "amd64")).resolves.toBeNull();

    stubFetch(async () => jsonResponse(MANIFEST_INDEX, { digest: "sha256:not-a-digest" }));
    await expect(getRemoteDigest(localCtx(), "nginx:1.25", "amd64")).resolves.toBeNull();
  });

  it("labels a single-manifest media type as platform, never index", async () => {
    stubFetch(async () =>
      jsonResponse(
        JSON.stringify({
          schemaVersion: 2,
          mediaType: "application/vnd.docker.distribution.manifest.v2+json",
        }),
        {
          digest: PLATFORM_DIGEST,
          mediaType: "application/vnd.docker.distribution.manifest.v2+json",
        },
      ),
    );

    await expect(getRemoteDigest(localCtx(), "nginx:1", "amd64")).resolves.toEqual({
      digest: PLATFORM_DIGEST,
      kind: "platform",
    });
  });

  it("returns null for registry errors and timeouts", async () => {
    stubFetch(async () => new Response("registry down", { status: 503 }));
    await expect(getRemoteDigest(localCtx(), "nginx:1.25", "amd64")).resolves.toBeNull();

    stubFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    await expect(fetchRegistryDigest("nginx:1.25", { timeoutMs: 5 })).resolves.toBeNull();
  });
});

describe("inspectImages", () => {
  function stubIndex(): void {
    stubFetch(async () => jsonResponse(MANIFEST_INDEX));
  }

  it("reports update_available when the index digest differs from RepoDigests", async () => {
    stubIndex();
    const result = await inspectImages(
      localCtx({ local: JSON.stringify(["nginx@sha256:old"]) }),
      ["nginx:1.25"],
      "amd64",
    );

    expect(result.status).toBe("update_available");
    expect(result.arch).toBe("amd64");
    expect(result.images).toEqual([
      {
        image: "nginx:1.25",
        status: "update_available",
        localDigest: "sha256:old",
        localDigests: ["sha256:old"],
        remoteDigest: INDEX_DIGEST,
        remoteKind: "index",
      },
    ]);
  });

  it("reports ok when the index digest is already in RepoDigests", async () => {
    stubIndex();
    const result = await inspectImages(localCtx(), ["nginx:1.25"], "amd64");

    expect(result.status).toBe("ok");
    expect(result.images[0].status).toBe("ok");
  });

  it("never compares a platform digest against RepoDigests", async () => {
    stubFetch(async () =>
      jsonResponse(
        JSON.stringify({
          schemaVersion: 2,
          mediaType: "application/vnd.oci.image.manifest.v1+json",
        }),
        {
          digest: PLATFORM_DIGEST,
          mediaType: "application/vnd.oci.image.manifest.v1+json",
        },
      ),
    );

    const result = await inspectImages(
      localCtx({ local: JSON.stringify([`nginx@${PLATFORM_DIGEST}`]) }),
      ["nginx:1.25"],
      "amd64",
    );

    expect(result.status).toBe("unknown");
    expect(result.images[0]).toMatchObject({
      status: "unknown",
      remoteDigest: PLATFORM_DIGEST,
      remoteKind: "platform",
    });
  });

  it("detects the server architecture with docker info when arch is omitted", async () => {
    stubIndex();
    const ctx = localCtx({ arch: "aarch64" });

    const result = await inspectImages(ctx, ["nginx:1.25"]);

    expect(result.arch).toBe("arm64");
    expect(ctx.commands[0]).toContain("docker info --format");
  });

  it("reports unknown for registry errors, missing local images and unknown architectures", async () => {
    stubFetch(async () => new Response("registry down", { status: 500 }));
    await expect(inspectImages(localCtx(), ["nginx:1.25"], "amd64")).resolves.toMatchObject({
      status: "unknown",
      images: [{ status: "unknown" }],
    });

    stubIndex();
    await expect(
      inspectImages(localCtx({ localCode: 1 }), ["nginx:1.25"], "amd64"),
    ).resolves.toMatchObject({ status: "unknown", images: [{ status: "unknown" }] });
  });

  it("reports unknown when the architecture cannot be determined", async () => {
    stubIndex();
    const result = await inspectImages(localCtx({ infoCode: 1 }), ["nginx:1.25"]);

    expect(result.arch).toBeNull();
    expect(result.images[0].status).toBe("unknown");
  });

  it("treats an image pinned by digest as unknown without guessing", async () => {
    const ctx = localCtx();

    const result = await inspectImages(ctx, [`nginx@${INDEX_DIGEST}`], "amd64");

    expect(result.status).toBe("unknown");
    expect(result.images[0]).toMatchObject({
      image: `nginx@${INDEX_DIGEST}`,
      status: "unknown",
      localDigest: null,
    });
  });
});
