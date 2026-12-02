import type { OsReleaseInfo } from "@/lib/discovery/types";

const DOUBLE_QUOTED_ESCAPE = /\\(["\\$`])/g;

export function parseOsRelease(text: string): OsReleaseInfo {
  const values = new Map<string, string>();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }

    const separator = line.indexOf("=");
    if (separator <= 0) {
      continue;
    }

    const key = line.slice(0, separator).trim();
    const value = parseValue(line.slice(separator + 1).trim());
    values.set(key, value);
  }

  return {
    name: values.get("NAME") ?? values.get("ID") ?? "",
    version: values.get("VERSION") ?? values.get("VERSION_ID") ?? "",
  };
}

function parseValue(value: string): string {
  if (value.length >= 2) {
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.endsWith(quote)) {
      const inner = value.slice(1, -1);
      return quote === '"' ? inner.replace(DOUBLE_QUOTED_ESCAPE, "$1") : inner;
    }
  }

  return value;
}
