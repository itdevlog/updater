const INDEX_MEDIA_TYPES = new Set([
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
]);

const MANIFEST_MEDIA_TYPES = new Set([
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
]);

const ACCEPT = [...INDEX_MEDIA_TYPES, ...MANIFEST_MEDIA_TYPES].join(", ");

const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;
const REPOSITORY_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/;
const TAG_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 1;

/** Only this public registry is ever contacted in this MVP. */
const DOCKER_HUB_REGISTRY = "registry-1.docker.io";
const ALLOWED_REGISTRIES = new Set([DOCKER_HUB_REGISTRY]);
const DOCKER_HUB_AUTH_HOST = "auth.docker.io";
const DOCKER_HUB_AUTH_PATH = "/token";

export interface RegistryDigest {
  digest: string;
  kind: "index" | "platform";
}

export interface RegistryDigestOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface ImageReference {
  registry: string;
  repository: string;
  reference: string;
}

/**
 * Resolves a digest from a digest-explicit registry source. Only the
 * `Docker-Content-Digest` header is trusted; the manifest body shape never
 * invents an index digest.
 *
 * Security boundaries:
 * - only the allowlisted public Docker Hub registry (and its exact token host)
 *   can be contacted, so image strings cannot reach internal services;
 * - redirects are manual and limited to the same exact allowlisted host;
 * - manifest/token bodies are bounded to 1 MiB;
 * - every failure is `unknown` (null) with no URL, token or body logging.
 */
export async function fetchRegistryDigest(
  image: string,
  options: RegistryDigestOptions = {},
): Promise<RegistryDigest | null> {
  if (options.signal?.aborted === true) {
    return null;
  }

  const parsed = parseImageReference(image);
  if (parsed === null) {
    return null;
  }

  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return null;
  }

  const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const url = manifestUrl(parsed);
    if (url === null) {
      return null;
    }

    let response = await requestWithRedirects(fetchImpl, url, null, controller.signal);
    if (response === null) {
      return null;
    }

    if (response.status === 401) {
      const challenge = parseBearerChallenge(response.headers.get("www-authenticate"));
      if (challenge === null) {
        return null;
      }
      const token = await fetchBearerToken(fetchImpl, challenge, controller.signal);
      if (token === null) {
        return null;
      }

      response = await requestWithRedirects(fetchImpl, url, token, controller.signal);
      if (response === null || !response.ok) {
        return null;
      }
    } else if (!response.ok) {
      return null;
    }

    const digest = response.headers.get("docker-content-digest")?.trim() ?? "";
    if (!DIGEST_PATTERN.test(digest)) {
      return null;
    }

    const text = await readBoundedText(response);
    if (text === null) {
      return null;
    }
    const kind = classifyMediaType(response.headers.get("content-type"), safeJson(text));
    if (kind === null) {
      return null;
    }

    return { digest, kind };
  } catch {
    // Timeouts, DNS failures, TLS errors and malformed responses all become
    // `unknown`; no token, URL or body detail is included in errors or logs.
    return null;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

export function parseImageReference(image: string): ImageReference | null {
  const trimmed = image.trim();
  if (trimmed.length === 0 || trimmed.includes("@")) {
    return null;
  }

  const slash = trimmed.lastIndexOf("/");
  const colon = trimmed.lastIndexOf(":");
  let name = trimmed;
  let reference = "latest";

  if (colon > slash) {
    name = trimmed.slice(0, colon);
    reference = trimmed.slice(colon + 1);
    if (!TAG_PATTERN.test(reference)) {
      return null;
    }
  }

  const parts = name.split("/");
  if (parts.some((part) => part.length === 0)) {
    return null;
  }

  let registry = DOCKER_HUB_REGISTRY;
  let repository = name;

  if (parts.length > 1 && isExplicitRegistry(parts[0])) {
    registry = parts[0] === "docker.io" ? DOCKER_HUB_REGISTRY : parts[0];
    repository = parts.slice(1).join("/");
  }

  if (!ALLOWED_REGISTRIES.has(registry)) {
    return null;
  }

  if (registry === DOCKER_HUB_REGISTRY && !repository.includes("/")) {
    repository = `library/${repository}`;
  }

  if (!REPOSITORY_PATTERN.test(repository)) {
    return null;
  }

  return { registry, repository, reference };
}

function isExplicitRegistry(value: string): boolean {
  return value === "localhost" || value.includes(".") || value.includes(":");
}

function manifestUrl(parsed: ImageReference): URL | null {
  if (!ALLOWED_REGISTRIES.has(parsed.registry)) {
    return null;
  }

  const url = new URL(
    `https://${parsed.registry}/v2/${parsed.repository}/manifests/${encodeURIComponent(
      parsed.reference,
    )}`,
  );

  return isAllowedManifestUrl(url, parsed.registry) ? url : null;
}

function isAllowedManifestUrl(url: URL, registry: string): boolean {
  return (
    url.protocol === "https:" &&
    url.hostname === registry &&
    (url.port === "" || url.port === "443") &&
    url.username === "" &&
    url.password === ""
  );
}

async function requestWithRedirects(
  fetchImpl: typeof fetch,
  url: URL,
  token: string | null,
  signal: AbortSignal,
): Promise<Response | null> {
  const headers: Record<string, string> = { Accept: ACCEPT };
  if (token !== null) {
    headers.Authorization = `Bearer ${token}`;
  }

  let current = url;

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    if (signal.aborted) {
      return null;
    }
    if (!isAllowedManifestUrl(current, DOCKER_HUB_REGISTRY)) {
      return null;
    }

    let response: Response;
    try {
      response = await fetchImpl(current.toString(), {
        method: "GET",
        headers,
        redirect: "manual",
        signal,
      });
    } catch {
      return null;
    }

    if (!isRedirectStatus(response.status)) {
      return response;
    }
    if (redirects === MAX_REDIRECTS) {
      return null;
    }

    const location = response.headers.get("location");
    if (location === null) {
      return null;
    }

    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      return null;
    }
    if (!isAllowedManifestUrl(next, DOCKER_HUB_REGISTRY)) {
      return null;
    }

    current = next;
  }

  return null;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

interface BearerChallenge {
  realm: URL;
  service: string | null;
  scope: string | null;
}

function parseBearerChallenge(header: string | null): BearerChallenge | null {
  if (header === null || !/^Bearer\s+/i.test(header)) {
    return null;
  }

  const attributes = new Map<string, string>();
  const pattern = /([A-Za-z][A-Za-z0-9_-]*)=(?:"([^"]*)"|([^,\s]+))/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(header)) !== null) {
    attributes.set(match[1].toLowerCase(), match[2] ?? match[3] ?? "");
  }

  const realmValue = attributes.get("realm") ?? "";
  let realm: URL;
  try {
    realm = new URL(realmValue);
  } catch {
    return null;
  }

  if (!isAllowedDockerHubAuthUrl(realm)) {
    return null;
  }

  return {
    realm,
    service: attributes.get("service") ?? null,
    scope: attributes.get("scope") ?? null,
  };
}

function isAllowedDockerHubAuthUrl(url: URL): boolean {
  return (
    url.protocol === "https:" &&
    url.hostname === DOCKER_HUB_AUTH_HOST &&
    (url.port === "" || url.port === "443") &&
    url.pathname === DOCKER_HUB_AUTH_PATH &&
    url.username === "" &&
    url.password === ""
  );
}

async function fetchBearerToken(
  fetchImpl: typeof fetch,
  challenge: BearerChallenge,
  signal: AbortSignal,
): Promise<string | null> {
  if (signal.aborted) {
    return null;
  }

  const url = new URL(challenge.realm);
  if (challenge.service !== null) {
    url.searchParams.set("service", challenge.service);
  }
  if (challenge.scope !== null) {
    url.searchParams.set("scope", challenge.scope);
  }

  if (!isAllowedDockerHubAuthUrl(url)) {
    return null;
  }

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal,
    });
  } catch {
    return null;
  }

  if (!response.ok) {
    return null;
  }

  const text = await readBoundedText(response);
  if (text === null) {
    return null;
  }

  const body = safeJson(text);
  if (body === null) {
    return null;
  }
  const token = body.token ?? body.access_token;

  return typeof token === "string" && token.length > 0 ? token : null;
}

/**
 * Reads at most `MAX_BODY_BYTES` from a response. A declared or streamed size
 * above the cap cancels the body and returns null instead of buffering it.
 */
async function readBoundedText(response: Response): Promise<string | null> {
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isFinite(length) || length < 0 || length > MAX_BODY_BYTES) {
      return null;
    }
  }

  if (response.body === null) {
    return "";
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value === undefined) {
        continue;
      }

      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder().decode(merged);
}

function classifyMediaType(
  contentType: string | null,
  body: Record<string, unknown> | null,
): "index" | "platform" | null {
  const fromHeader = normalizeMediaType(contentType);
  const fromBody =
    body !== null && typeof body.mediaType === "string" ? normalizeMediaType(body.mediaType) : null;
  const mediaType = fromHeader ?? fromBody;

  if (mediaType === null) {
    return null;
  }
  if (INDEX_MEDIA_TYPES.has(mediaType)) {
    return "index";
  }
  if (MANIFEST_MEDIA_TYPES.has(mediaType)) {
    return "platform";
  }

  return null;
}

function normalizeMediaType(value: string | null): string | null {
  const mediaType = value?.split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType.length === 0 ? null : mediaType;
}

function safeJson(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
