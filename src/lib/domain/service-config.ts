import { z } from "zod";
import { assertSafeAbsolutePath } from "@/lib/domain/command";
import { isServiceType, type ServiceType } from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";

function safeAbsolutePath(field: string) {
  return z.string().superRefine((value, ctx) => {
    try {
      assertSafeAbsolutePath(value, field);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message: error instanceof Error ? error.message : `Invalid ${field}`,
      });
    }
  });
}

const nonEmptyString = z.string().min(1);
const nullableString = z.string().min(1).nullable();

/**
 * Admin-authored, read-only version commands. They run on the target host as
 * shell commands, so they are bounded and reject control characters instead of
 * being shell-quoted as data.
 */
const versionCommandString = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), {
    message: "must not contain control characters",
  })
  .nullable()
  .optional();

export const composeConfigSchema = z
  .object({
    projectName: nonEmptyString,
    configFiles: z.array(safeAbsolutePath("configFiles")).min(1),
    workdir: safeAbsolutePath("workdir"),
    buildServices: z.array(nonEmptyString),
  })
  .strict();

export const gitConfigSchema = z
  .object({
    repoPath: safeAbsolutePath("repoPath"),
    branch: nullableString,
    remote: nullableString,
    buildCommand: nullableString,
    restartCommand: nullableString,
    restartKind: z.enum(["systemd", "compose", "custom"]).nullable(),
    systemdUnit: nullableString,
    composeProject: nullableString,
  })
  .strict();

export const systemdConfigSchema = z
  .object({
    unit: nonEmptyString,
    repoPath: safeAbsolutePath("repoPath").nullable(),
    updateCommand: nullableString,
    versionCommand: versionCommandString,
    latestVersionCommand: versionCommandString,
  })
  .strict();

export const containerConfigSchema = z
  .object({
    containerName: nonEmptyString,
    image: nonEmptyString,
  })
  .strict();

export type ComposeConfig = z.infer<typeof composeConfigSchema>;
export type GitConfig = z.infer<typeof gitConfigSchema>;
export type SystemdConfig = z.infer<typeof systemdConfigSchema>;
export type ContainerConfig = z.infer<typeof containerConfigSchema>;

export type ServiceConfig = ComposeConfig | GitConfig | SystemdConfig | ContainerConfig;

export interface ServiceConfigMap {
  compose: ComposeConfig;
  git: GitConfig;
  systemd: SystemdConfig;
  container: ContainerConfig;
}

export function serviceConfigSchema(type: ServiceType): z.ZodType<ServiceConfig> {
  switch (type) {
    case "compose":
      return composeConfigSchema;
    case "git":
      return gitConfigSchema;
    case "systemd":
      return systemdConfigSchema;
    case "container":
      return containerConfigSchema;
    default:
      throw invalidConfig(type, new Error(`Unknown service type: ${String(type)}`));
  }
}

export function parseServiceConfig<T extends ServiceType>(
  type: T,
  value: unknown,
): ServiceConfigMap[T] {
  if (!isServiceType(type)) {
    throw invalidConfig(type, new Error(`Unknown service type: ${String(type)}`));
  }

  const result = serviceConfigSchema(type).safeParse(value);
  if (!result.success) {
    throw invalidConfig(type, result.error);
  }

  return result.data as ServiceConfigMap[T];
}

function invalidConfig(type: string, cause: unknown): UpdaterError {
  const detail = cause instanceof Error ? cause.message : String(cause);

  return new UpdaterError("CONFIG_INVALID", `CONFIG_INVALID: invalid ${type} config: ${detail}`, {
    cause,
  });
}
