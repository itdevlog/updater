import type { z } from "zod";

/** Shown when an issue has no more specific translation. */
export const SERVICE_FORM_ERROR_FALLBACK = "services.form.error";

/**
 * Every dictionary key the editor can show for a config validation issue.
 * Kept exported so tests can assert RU/EN coverage and parity.
 */
export const SERVICE_FORM_ERROR_KEYS = [
  SERVICE_FORM_ERROR_FALLBACK,
  "services.form.error.branch",
  "services.form.error.buildServiceRequired",
  "services.form.error.command",
  "services.form.error.configFilesRequired",
  "services.form.error.containerName",
  "services.form.error.image",
  "services.form.error.path",
  "services.form.error.projectName",
  "services.form.error.remote",
  "services.form.error.required",
  "services.form.error.restartKind",
  "services.form.error.unit",
] as const;

const FIELD_KEYS: Readonly<Record<string, string>> = {
  projectName: "services.form.error.projectName",
  composeProject: "services.form.error.projectName",
  workdir: "services.form.error.path",
  repoPath: "services.form.error.path",
  unit: "services.form.error.unit",
  systemdUnit: "services.form.error.unit",
  containerName: "services.form.error.containerName",
  image: "services.form.error.image",
  branch: "services.form.error.branch",
  remote: "services.form.error.remote",
  buildCommand: "services.form.error.command",
  restartCommand: "services.form.error.command",
  updateCommand: "services.form.error.command",
  restartKind: "services.form.error.restartKind",
};

/**
 * Maps a Zod issue from `serviceConfigSchema(type)` to a localized dictionary
 * key. Raw Zod messages are English implementation details and must never be
 * rendered in the RU/EN-only UI.
 */
export function serviceFormErrorKey(issue: z.ZodIssue): string {
  const field = issue.path.length > 0 ? String(issue.path[0]) : "";

  if (field === "configFiles") {
    if (issue.code === "invalid_type" || (issue.code === "too_small" && issue.path.length === 1)) {
      return "services.form.error.configFilesRequired";
    }
    return "services.form.error.path";
  }

  if (field === "buildServices") {
    return issue.code === "too_small"
      ? "services.form.error.buildServiceRequired"
      : "services.form.error.required";
  }

  const mapped = FIELD_KEYS[field];
  if (mapped !== undefined) {
    return mapped;
  }

  return issue.code === "too_small" ? "services.form.error.required" : SERVICE_FORM_ERROR_FALLBACK;
}
