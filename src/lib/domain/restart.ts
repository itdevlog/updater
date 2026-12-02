import type { ComposeConfig, GitConfig } from "@/lib/domain/service-config";
import { privilegedCommand } from "@/lib/domain/command";
import { shellQuote } from "@/lib/domain/shell-quote";

export type GitRestartFields = Pick<
  GitConfig,
  "restartCommand" | "restartKind" | "systemdUnit" | "composeProject"
>;

export interface StructuredRestartInput {
  systemdUnit?: string | null;
  composeProject?: string | null;
  composeConfigFiles?: readonly string[] | null;
  composeWorkdir?: string | null;
  composeConfig?: ComposeConfig | null;
  customCommand?: string | null;
  isRoot?: boolean;
}

/**
 * The single compose restart command used by discovery, updaters and the git
 * config editor. Pinning the project name, every config file and the project
 * directory keeps Compose from selecting an ambiguous project.
 */
export function buildComposeRestartCommand(config: ComposeConfig): string {
  const args = ["docker", "compose", "-p", shellQuote(config.projectName)];

  for (const configFile of config.configFiles) {
    args.push("-f", shellQuote(configFile));
  }

  args.push("--project-directory", shellQuote(config.workdir), "up", "-d");
  return args.join(" ");
}

/**
 * Rebuilds the persisted restart fields from structured editor choices. The
 * selected kind survives incomplete input so the editor can keep showing the
 * unit/project fields; an incomplete target never fabricates a command.
 */
export function buildStructuredRestart(
  kind: GitConfig["restartKind"],
  input: StructuredRestartInput = {},
): GitRestartFields {
  if (kind === null) {
    return {
      restartCommand: null,
      restartKind: null,
      systemdUnit: null,
      composeProject: null,
    };
  }

  if (kind === "systemd") {
    const unit = input.systemdUnit?.trim() ?? "";
    if (unit.length === 0) {
      return {
        restartCommand: null,
        restartKind: "systemd",
        systemdUnit: null,
        composeProject: null,
      };
    }

    return {
      restartCommand: privilegedCommand(`systemctl restart ${shellQuote(unit)}`),
      restartKind: "systemd",
      systemdUnit: unit,
      composeProject: null,
    };
  }

  if (kind === "compose") {
    const config = input.composeConfig ?? null;
    const project = (config?.projectName ?? input.composeProject ?? "").trim();
    const configFiles = [...(config?.configFiles ?? input.composeConfigFiles ?? [])];
    const workdir = (config?.workdir ?? input.composeWorkdir ?? "").trim();

    return {
      restartCommand:
        project.length > 0 && configFiles.length > 0 && workdir.length > 0
          ? buildComposeRestartCommand({
              projectName: project,
              configFiles,
              workdir,
              buildServices: config?.buildServices ?? [],
            })
          : null,
      restartKind: "compose",
      systemdUnit: null,
      composeProject: project.length > 0 ? project : null,
    };
  }

  const command = input.customCommand?.trim() ?? "";
  return {
    restartCommand: command.length === 0 ? null : command,
    restartKind: "custom",
    systemdUnit: null,
    composeProject: null,
  };
}
