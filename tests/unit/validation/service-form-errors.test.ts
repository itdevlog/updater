import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { serviceConfigSchema } from "@/lib/domain/service-config";
import { getMessages, t, type Locale } from "@/lib/i18n/config";
import {
  SERVICE_FORM_ERROR_FALLBACK,
  SERVICE_FORM_ERROR_KEYS,
  serviceFormErrorKey,
} from "@/lib/validation/service-form-errors";

function firstIssue(type: Parameters<typeof serviceConfigSchema>[0], config: unknown): z.ZodIssue {
  const result = serviceConfigSchema(type).safeParse(config);
  expect(result.success, `${type} config should be rejected`).toBe(false);
  if (result.success) {
    throw new Error("expected validation failure");
  }
  const issue = result.error.issues[0];
  if (issue === undefined) {
    throw new Error("expected at least one validation issue");
  }
  return issue;
}

describe("serviceFormErrorKey", () => {
  it("maps invalid absolute paths for git, compose and systemd", () => {
    expect(serviceFormErrorKey(firstIssue("git", { repoPath: "relative" }))).toBe(
      "services.form.error.path",
    );
    expect(
      serviceFormErrorKey(
        firstIssue("compose", {
          projectName: "shop",
          configFiles: ["compose.yaml"],
          workdir: "/srv/shop",
          buildServices: [],
        }),
      ),
    ).toBe("services.form.error.path");
    expect(
      serviceFormErrorKey(
        firstIssue("compose", {
          projectName: "shop",
          configFiles: ["/srv/shop/compose.yaml"],
          workdir: "relative",
          buildServices: [],
        }),
      ),
    ).toBe("services.form.error.path");
    expect(
      serviceFormErrorKey(
        firstIssue("systemd", {
          unit: "api.service",
          repoPath: "../etc",
          updateCommand: null,
        }),
      ),
    ).toBe("services.form.error.path");
  });

  it("maps missing compose files and empty build service names", () => {
    expect(
      serviceFormErrorKey(
        firstIssue("compose", {
          projectName: "shop",
          configFiles: [],
          workdir: "/srv/shop",
          buildServices: [],
        }),
      ),
    ).toBe("services.form.error.configFilesRequired");

    expect(
      serviceFormErrorKey(
        firstIssue("compose", {
          projectName: "shop",
          workdir: "/srv/shop",
          buildServices: [],
        }),
      ),
    ).toBe("services.form.error.configFilesRequired");

    expect(
      serviceFormErrorKey(
        firstIssue("compose", {
          projectName: "shop",
          configFiles: ["/srv/shop/compose.yaml"],
          workdir: "/srv/shop",
          buildServices: [""],
        }),
      ),
    ).toBe("services.form.error.buildServiceRequired");
  });

  it("maps required field errors for compose, systemd and containers", () => {
    expect(
      serviceFormErrorKey(
        firstIssue("compose", {
          projectName: "  ",
          configFiles: ["/srv/shop/compose.yaml"],
          workdir: "/srv/shop",
          buildServices: [],
        }),
      ),
    ).toBe("services.form.error.projectName");

    expect(
      serviceFormErrorKey(
        firstIssue("systemd", { unit: "  ", repoPath: null, updateCommand: null }),
      ),
    ).toBe("services.form.error.unit");

    expect(
      serviceFormErrorKey(firstIssue("container", { containerName: "", image: "nginx:1.27" })),
    ).toBe("services.form.error.containerName");

    expect(serviceFormErrorKey(firstIssue("container", { containerName: "web", image: " " }))).toBe(
      "services.form.error.image",
    );
  });

  it("maps git enums and optional text fields", () => {
    expect(
      serviceFormErrorKey(firstIssue("git", { repoPath: "/srv/app", restartKind: "invalid-kind" })),
    ).toBe("services.form.error.restartKind");

    expect(serviceFormErrorKey(firstIssue("git", { repoPath: "/srv/app", branch: 42 }))).toBe(
      "services.form.error.branch",
    );

    expect(serviceFormErrorKey(firstIssue("git", { repoPath: "/srv/app", remote: 42 }))).toBe(
      "services.form.error.remote",
    );

    expect(serviceFormErrorKey(firstIssue("git", { repoPath: "/srv/app", buildCommand: 42 }))).toBe(
      "services.form.error.command",
    );

    expect(
      serviceFormErrorKey(firstIssue("git", { repoPath: "/srv/app", restartCommand: 42 })),
    ).toBe("services.form.error.command");

    expect(
      serviceFormErrorKey(firstIssue("systemd", { unit: "api.service", updateCommand: 42 })),
    ).toBe("services.form.error.command");

    expect(serviceFormErrorKey(firstIssue("git", { repoPath: "/srv/app", systemdUnit: 42 }))).toBe(
      "services.form.error.unit",
    );

    expect(
      serviceFormErrorKey(firstIssue("git", { repoPath: "/srv/app", composeProject: 42 })),
    ).toBe("services.form.error.projectName");
  });

  it("falls back to the generic save error for unknown paths and codes", () => {
    expect(
      serviceFormErrorKey({
        code: "custom",
        path: ["mysteryField"],
        message: "raw zod message that must never reach the UI",
      } as z.ZodIssue),
    ).toBe(SERVICE_FORM_ERROR_FALLBACK);

    expect(
      serviceFormErrorKey({
        code: "too_small",
        path: ["mysteryField"],
        message: "raw zod message that must never reach the UI",
      } as z.ZodIssue),
    ).toBe("services.form.error.required");
  });
});

describe("service form validation translations", () => {
  const locales: Locale[] = ["ru", "en"];

  it("translates every mapped key in both dictionaries", () => {
    for (const locale of locales) {
      const messages = getMessages(locale);
      for (const key of SERVICE_FORM_ERROR_KEYS) {
        expect(messages[key], `${locale} is missing ${key}`).toBeTruthy();
        const text = t(locale, key);
        expect(text, `${locale} left ${key} untranslated`).not.toBe(key);
        expect(text.trim()).not.toBe("");
      }
    }
  });

  it("has RU/EN parity for every mapped key", () => {
    const ru = getMessages("ru");
    const en = getMessages("en");

    expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort());
    for (const key of SERVICE_FORM_ERROR_KEYS) {
      expect(ru).toHaveProperty(key);
      expect(en).toHaveProperty(key);
    }
  });

  it("never renders the raw English Zod message", () => {
    const issues = [
      firstIssue("git", { repoPath: "relative" }),
      firstIssue("compose", {
        projectName: "shop",
        configFiles: [],
        workdir: "/srv/shop",
        buildServices: [],
      }),
      firstIssue("systemd", { unit: "", repoPath: null, updateCommand: null }),
      firstIssue("container", { containerName: "web", image: "" }),
    ];

    for (const issue of issues) {
      const key = serviceFormErrorKey(issue);
      for (const locale of locales) {
        const text = t(locale, key);
        expect(text).not.toContain(issue.message);
        expect(text).not.toMatch(/must (be|not|contain)/);
      }
    }
  });
});
