const INTERNAL_ORIGIN = "http://internal.local";

/**
 * Sanitizes the post-login `next` destination.
 *
 * Only same-origin relative paths are accepted. The check runs on the
 * normalized URL as well as the raw input, because values such as
 * `/..//evil.com` parse with an internal origin but normalize to a
 * protocol-relative path (`//evil.com`).
 */
export function safeNextPath(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (candidate === undefined || !candidate.startsWith("/") || candidate.startsWith("//")) {
    return "/";
  }
  if (candidate.includes("\\")) {
    return "/";
  }

  let url: URL;
  try {
    url = new URL(candidate, INTERNAL_ORIGIN);
  } catch {
    return "/";
  }

  if (url.origin !== INTERNAL_ORIGIN) {
    return "/";
  }

  const { pathname } = url;
  if (!pathname.startsWith("/") || pathname.startsWith("//") || pathname.includes("\\")) {
    return "/";
  }

  return `${pathname}${url.search}${url.hash}`;
}
