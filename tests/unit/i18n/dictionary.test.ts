import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";
import ru from "@/messages/ru.json";

function flattenKeys(value: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(value).flatMap(([key, entry]) => {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
      return flattenKeys(entry as Record<string, unknown>, path);
    }
    return [path];
  });
}

function leafValues(value: Record<string, unknown>, prefix = ""): Array<[string, unknown]> {
  return Object.entries(value).flatMap(([key, entry]) => {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
      return leafValues(entry as Record<string, unknown>, path);
    }
    return [[path, entry] as [string, unknown]];
  });
}

describe("message dictionaries", () => {
  it("have identical keys in RU and EN", () => {
    expect(flattenKeys(en).sort()).toEqual(flattenKeys(ru).sort());
  });

  it("contain only non-empty string values", () => {
    for (const [key, value] of [...leafValues(ru), ...leafValues(en)]) {
      expect(typeof value, `${key} must be a string`).toBe("string");
      expect((value as string).trim(), `${key} must not be empty`).not.toBe("");
    }
  });

  it("define all error codes used by the application", async () => {
    const { ERROR_CODES } = await import("@/lib/errors");

    for (const code of ERROR_CODES) {
      expect(ru, `ru is missing errors.${code}`).toHaveProperty(`errors.${code}`);
      expect(en, `en is missing errors.${code}`).toHaveProperty(`errors.${code}`);
    }
  });
});
