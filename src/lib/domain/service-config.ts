import { z } from "zod";

import { UpdaterError } from "@/lib/errors";

import { assertSafeAbsolutePath } from "./command";
import type { ServiceType } from "./types";

function absolutePath(field: string) {
  return z.string().refine(
    (value) => {
      try {
        assertSafeAbsolutePath(value, field);
        return true;
      } catch {
        return false;
      }
    },
    { message: `${field} must be an absolute, normalized path without NUL or ".." segments` },
  );
}

const nonEmptyText = (field: string) => z.string().trim().min(1, `${field} must not be empty`);

export const composeConfigSchema = z.object({
  projectName: nonEmptyText("projectName"),
  configFiles: z
    .array(absolutePath("configFiles"))
    .min(1, "configFiles must contain at least one path"),
  workdir: absolutePath("workdir"),
  buildServices: z.array(nonEmptyText("buildServices")).default([]),
});

export const gitConfigSchema = z.object({
  repoPath: absolutePath("repoPath"),
  branch: z.string().nullable().default(null),
  remote: z.string().nullable().default(null),
  buildCommand: z.string().nullable().default(null),
  restartCommand: z.string().nullable().default(null),
  restartKind: z.enum(["systemd", "compose", "custom"]).nullable().default(null),
  systemdUnit: z.string().nullable().default(null),
  composeProject: z.string().nullable().default(null),
});

export const systemdConfigSchema = z.object({
  unit: nonEmptyText("unit"),
  repoPath: absolutePath("repoPath").nullable().default(null),
  updateCommand: z.string().nullable().default(null),
});

export const containerConfigSchema = z.object({
  containerName: nonEmptyText("containerName"),
  image: nonEmptyText("image"),
});

export type ComposeConfig = z.infer<typeof composeConfigSchema>;
export type GitConfig = z.infer<typeof gitConfigSchema>;
export type SystemdConfig = z.infer<typeof systemdConfigSchema>;
export type ContainerConfig = z.infer<typeof containerConfigSchema>;

export interface ServiceConfigMap {
  compose: ComposeConfig;
  git: GitConfig;
  systemd: SystemdConfig;
  container: ContainerConfig;
}

export type ServiceConfig = ServiceConfigMap[ServiceType];
export type ServiceConfigFor<T extends ServiceType> = ServiceConfigMap[T];

const configSchemas: { [T in ServiceType]: z.ZodType<ServiceConfigFor<T>> } = {
  compose: composeConfigSchema,
  git: gitConfigSchema,
  systemd: systemdConfigSchema,
  container: containerConfigSchema,
};

export function serviceConfigSchema<T extends ServiceType>(
  type: T,
): z.ZodType<ServiceConfigFor<T>> {
  const schema = configSchemas[type];
  if (schema === undefined) {
    throw new UpdaterError(
      "CONFIG_INVALID",
      `CONFIG_INVALID: unknown service type "${String(type)}"`,
    );
  }

  return schema;
}

/**
 * Parses and validates the `config` column for a service type. The returned
 * object is typed for the requested type and has defaults applied.
 */
export function parseServiceConfig<T extends ServiceType>(
  type: T,
  value: unknown,
): ServiceConfigFor<T> {
  const parsed = serviceConfigSchema(type).safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new UpdaterError("CONFIG_INVALID", `CONFIG_INVALID: invalid ${type} config: ${issues}`, {
      details: parsed.error.issues,
    });
  }

  return parsed.data;
}
