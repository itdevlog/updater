import { UpdaterError } from "@/lib/errors";

/** Narrows an unknown JSON value to a plain object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Decodes command output that is either already parsed or raw JSON text.
 * Empty output becomes `null`; invalid JSON fails loudly so the scan can turn
 * it into a warning instead of silently reporting an empty result.
 */
export function decodeJson(value: unknown, label: string): unknown {
  if (typeof value !== "string") {
    return value;
  }

  const text = value.trim();
  if (text === "") {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch (cause) {
    throw new UpdaterError("INTERNAL", `failed to parse ${label} JSON output`, { cause });
  }
}

/**
 * Decodes JSON that may be one document or one document per line, as produced
 * by tools like `docker image inspect --format '{{json .RepoDigests}}'`.
 */
export function decodeJsonLines(value: unknown, label: string): unknown[] {
  if (typeof value !== "string") {
    return [value];
  }

  const text = value.trim();
  if (text === "") {
    return [];
  }

  try {
    return [JSON.parse(text) as unknown];
  } catch {
    // Fall through and try line-delimited documents.
  }

  const documents: unknown[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "") {
      continue;
    }
    try {
      documents.push(JSON.parse(trimmed) as unknown);
    } catch (cause) {
      throw new UpdaterError("INTERNAL", `failed to parse ${label} JSON output`, { cause });
    }
  }

  return documents;
}

/** Returns a string property, or `null` when absent or of another type. */
export function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}
