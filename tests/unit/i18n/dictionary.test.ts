import { describe, expect, it } from "vitest";
import { NAVIGATION } from "@/components/layout/navigation";
import { ERROR_CODES } from "@/lib/errors";
import {
  LOCALE_COOKIE,
  flattenKeys,
  formatDate,
  getMessages,
  isLocale,
  resolveLocale,
  t,
} from "@/lib/i18n/config";
import en from "@/messages/en.json";
import ru from "@/messages/ru.json";

describe("translation dictionaries", () => {
  it("have identical flat key sets", () => {
    expect(flattenKeys(en).sort()).toEqual(flattenKeys(ru).sort());
    expect(new Set(flattenKeys(en)).size).toBe(flattenKeys(en).length);
    expect(new Set(flattenKeys(ru)).size).toBe(flattenKeys(ru).length);
  });

  it("store every message as a flat dot-separated string key", () => {
    for (const dictionary of [ru, en]) {
      for (const [key, value] of Object.entries(dictionary)) {
        expect(key).toMatch(/^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+$/);
        expect(typeof value).toBe("string");
        expect(value.length).toBeGreaterThan(0);
      }
    }
  });

  it("flattens nested dictionaries into dot-separated keys", () => {
    expect(
      flattenKeys({
        nav: { overview: "Overview", services: "Services" },
        jobs: { count: { one: "1 job", other: "{count} jobs" } },
      }),
    ).toEqual(["nav.overview", "nav.services", "jobs.count.one", "jobs.count.other"]);
  });

  it("pins the actual shell navigation sequence", () => {
    expect(NAVIGATION.map((item) => item.href)).toEqual([
      "/",
      "/servers",
      "/keys",
      "/services",
      "/jobs",
      "/settings",
    ]);
    expect(NAVIGATION.map((item) => item.key)).toEqual([
      "nav.overview",
      "nav.servers",
      "nav.keys",
      "nav.services",
      "nav.jobs",
      "nav.settings",
    ]);
  });

  it("contains translated labels for every shell destination", () => {
    for (const item of NAVIGATION) {
      expect(ru).toHaveProperty(item.key);
      expect(en).toHaveProperty(item.key);
    }
  });

  it.each(ERROR_CODES)("provides a localized message for %s", (code) => {
    expect(ru).toHaveProperty(`errors.${code}`);
    expect(en).toHaveProperty(`errors.${code}`);
    expect(t("ru", `errors.${code}`)).not.toBe(`errors.${code}`);
    expect(t("en", `errors.${code}`)).not.toBe(`errors.${code}`);
  });

  it("returns the dictionary for a known locale", () => {
    expect(getMessages("ru")).toBe(ru);
    expect(getMessages("en")).toBe(en);
  });

  it("validates cookie values strictly", () => {
    expect(LOCALE_COOKIE).toBe("updater_locale");
    expect(isLocale("ru")).toBe(true);
    expect(isLocale("en")).toBe(true);
    expect(isLocale("de")).toBe(false);
    expect(isLocale("EN")).toBe(false);
    expect(isLocale(" en ")).toBe(false);
    expect(isLocale("")).toBe(false);
    expect(isLocale(undefined)).toBe(false);
    expect(isLocale(null)).toBe(false);
    expect(isLocale(42)).toBe(false);
  });

  it("resolves locale with cookie precedence, then settings, then ru", () => {
    expect(resolveLocale("en", "ru")).toBe("en");
    expect(resolveLocale("ru", "en")).toBe("ru");
    expect(resolveLocale(undefined, "en")).toBe("en");
    expect(resolveLocale("invalid", "en")).toBe("en");
    expect(resolveLocale("", "en")).toBe("en");
    expect(resolveLocale(undefined, undefined)).toBe("ru");
    expect(resolveLocale("de", "fr")).toBe("ru");
  });
});

describe("pluralization", () => {
  it("uses Russian plural categories through Intl.PluralRules", () => {
    expect(t("ru", "jobs.count", { count: 1 })).toBe("1 задание");
    expect(t("ru", "jobs.count", { count: 2 })).toBe("2 задания");
    expect(t("ru", "jobs.count", { count: 3 })).toBe("3 задания");
    expect(t("ru", "jobs.count", { count: 4 })).toBe("4 задания");
    expect(t("ru", "jobs.count", { count: 5 })).toBe("5 заданий");
    expect(t("ru", "jobs.count", { count: 11 })).toBe("11 заданий");
    expect(t("ru", "jobs.count", { count: 21 })).toBe("21 задание");
    expect(t("ru", "jobs.count", { count: 22 })).toBe("22 задания");
    expect(t("ru", "jobs.count", { count: 25 })).toBe("25 заданий");
    expect(t("ru", "jobs.count", { count: 0 })).toBe("0 заданий");
    expect(t("ru", "jobs.count", { count: 1.5 })).toBe("1.5 задания");
  });

  it("uses English plural categories through Intl.PluralRules", () => {
    expect(t("en", "jobs.count", { count: 0 })).toBe("0 jobs");
    expect(t("en", "jobs.count", { count: 1 })).toBe("1 job");
    expect(t("en", "jobs.count", { count: 2 })).toBe("2 jobs");
    expect(t("en", "jobs.count", { count: 21 })).toBe("21 jobs");
    expect(t("en", "jobs.count", { count: 1.5 })).toBe("1.5 jobs");
  });
});

describe("interpolation", () => {
  it("replaces named variables", () => {
    expect(t("ru", "jobs.count", { count: 2 })).toBe("2 задания");
    expect(t("en", "jobs.count", { count: 2 })).toBe("2 jobs");
  });

  it("leaves unknown placeholders untouched instead of rendering undefined", () => {
    expect(t("ru", "jobs.count.few", {})).toBe("{count} задания");
    expect(t("en", "jobs.count.other", {})).toBe("{count} jobs");
    expect(t("ru", "jobs.count.few", { count: 2, extra: "ignored" })).toBe("2 задания");
  });

  it("returns the key when a message is missing", () => {
    expect(t("ru", "missing.key")).toBe("missing.key");
    expect(t("en", "missing.key")).toBe("missing.key");
  });
});

describe("date formatting", () => {
  const instant = new Date("2026-01-01T23:30:00.000Z");

  it("delegates to Intl.DateTimeFormat with the requested locale and timezone", () => {
    const expected = new Intl.DateTimeFormat("ru", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(instant);

    expect(formatDate(instant, "ru", "UTC")).toBe(expected);
  });

  it("applies the configured timezone", () => {
    expect(formatDate(instant, "en", "Europe/Moscow")).not.toBe(formatDate(instant, "en", "UTC"));
  });
});
