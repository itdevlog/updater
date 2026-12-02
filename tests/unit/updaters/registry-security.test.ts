import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchRegistryDigest } from "@/lib/updaters/registry";

const INDEX_DIGEST = `sha256:${"7".repeat(64)}`;
const INDEX_BODY = JSON.stringify({
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.index.v1+json",
});

function indexResponse(): Response {
  return new Response(INDEX_BODY, {
    status: 200,
    headers: {
      "content-type": "application/vnd.oci.image.index.v1+json",
      "docker-content-digest": INDEX_DIGEST,
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function stub(handler: (url: string, init: RequestInit) => Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return handler(url, init ?? {});
  });
  vi.stubGlobal("fetch", fetchMock);

  return { calls, fetchMock };
}

describe("registry SSRF boundaries", () => {
  it.each([
    "127.0.0.1/app:1",
    "10.0.0.5/app:1",
    "192.168.1.20/app:1",
    "169.254.169.254/latest/meta-data",
    "localhost/app:1",
    "registry.example.com:5000/app:1",
    "internal.corp/app:1",
    "[::1]/app:1",
  ])("never queries a non-allowlisted registry (%s)", async (image) => {
    const { fetchMock } = stub(async () => indexResponse());

    await expect(fetchRegistryDigest(image)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an arbitrary bearer realm without contacting it", async () => {
    const { calls } = stub(async (url) => {
      if (url.includes("/manifests/")) {
        return new Response("unauthorized", {
          status: 401,
          headers: {
            "www-authenticate":
              'Bearer realm="https://127.0.0.1/token",service="registry.docker.io",scope="repository:library/nginx:pull"',
          },
        });
      }

      return new Response(JSON.stringify({ token: "leaked" }), { status: 200 });
    });

    await expect(fetchRegistryDigest("nginx:1.25")).resolves.toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://registry-1.docker.io/v2/library/nginx/manifests/1.25");
  });

  it("does not follow a redirect to another host", async () => {
    const { calls } = stub(async (url) => {
      if (url.includes("/manifests/")) {
        return new Response("moved", {
          status: 302,
          headers: { location: "https://evil.example/manifest" },
        });
      }

      return indexResponse();
    });

    await expect(fetchRegistryDigest("nginx:1.25")).resolves.toBeNull();
    expect(calls.map((call) => call.url)).toEqual([
      "https://registry-1.docker.io/v2/library/nginx/manifests/1.25",
    ]);
  });

  it("rejects an oversized manifest body by content length", async () => {
    stub(
      async () =>
        new Response("{}", {
          status: 200,
          headers: {
            "content-type": "application/vnd.oci.image.index.v1+json",
            "docker-content-digest": INDEX_DIGEST,
            "content-length": String(2 * 1024 * 1024),
          },
        }),
    );

    await expect(fetchRegistryDigest("nginx:1.25")).resolves.toBeNull();
  });

  it("rejects an oversized streamed manifest body without content length", async () => {
    stub(
      async () =>
        new Response("x".repeat(1024 * 1024 + 1), {
          status: 200,
          headers: {
            "content-type": "application/vnd.oci.image.index.v1+json",
            "docker-content-digest": INDEX_DIGEST,
          },
        }),
    );

    await expect(fetchRegistryDigest("nginx:1.25")).resolves.toBeNull();
  });

  it("returns null before fetching when the supplied signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { fetchMock } = stub(async () => indexResponse());

    await expect(
      fetchRegistryDigest("nginx:1.25", { signal: controller.signal }),
    ).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
