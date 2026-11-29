import { describe, expect, it } from "vitest";

import { getMessages, t } from "@/lib/i18n/config";

describe("t", () => {
  it("translates simple keys per locale", () => {
    expect(t("ru", "nav.overview")).toBe("Обзор");
    expect(t("en", "nav.overview")).toBe("Overview");
  });

  it("interpolates variables", () => {
    expect(t("ru", "login.submit")).toBe("Войти");
    expect(t("en", "login.submit")).toBe("Sign in");
  });

  it("uses Russian plural forms for counts", () => {
    expect(t("ru", "jobs.count", { count: 1 })).toBe("1 задание");
    expect(t("ru", "jobs.count", { count: 2 })).toBe("2 задания");
    expect(t("ru", "jobs.count", { count: 5 })).toBe("5 заданий");
    expect(t("ru", "jobs.count", { count: 21 })).toBe("21 задание");
    expect(t("ru", "jobs.count", { count: 12 })).toBe("12 заданий");
  });

  it("uses English plural forms for counts", () => {
    expect(t("en", "jobs.count", { count: 1 })).toBe("1 job");
    expect(t("en", "jobs.count", { count: 2 })).toBe("2 jobs");
    expect(t("en", "jobs.count", { count: 0 })).toBe("0 jobs");
  });

  it("falls back to the key when a translation is missing", () => {
    expect(t("ru", "does.not.exist")).toBe("does.not.exist");
  });

  it("exposes the dictionary for a locale", () => {
    expect(getMessages("ru")["nav.jobs"]).toBe("Задания");
    expect(getMessages("en")["nav.jobs"]).toBe("Jobs");
  });
});
