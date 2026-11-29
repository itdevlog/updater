import type { OsRelease } from "../types";

function unquote(value: string): string {
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    return value.slice(1, -1).replace(/\\(["\\$`])/g, "$1");
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * Parses `/etc/os-release`. Values may be quoted or bare; later keys win.
 * Missing fields are returned as `null` rather than empty strings.
 */
export function parseOsRelease(text: string): OsRelease {
  const values = new Map<string, string>();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }

    const separator = line.indexOf("=");
    if (separator <= 0) {
      continue;
    }

    const key = line.slice(0, separator).trim();
    if (key === "") {
      continue;
    }

    values.set(key, unquote(line.slice(separator + 1).trim()));
  }

  const first = (keys: string[]): string | null => {
    for (const key of keys) {
      const value = values.get(key)?.trim();
      if (value !== undefined && value !== "") {
        return value;
      }
    }
    return null;
  };

  return {
    name: first(["NAME", "PRETTY_NAME"]),
    version: first(["VERSION", "VERSION_ID"]),
  };
}
