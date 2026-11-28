import path from "node:path";

import { parse as parseYaml } from "yaml";

import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import type { ComposeConfig, GitConfig } from "@/lib/domain/service-config";
import { UpdaterError } from "@/lib/errors";

import { isRecord } from "./parsers/json";
import type { FileProbe, GitRepoInfo, RestartTarget, RestartTargetKind } from "./types";

const COMPOSE_FILES = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];
const MAX_METADATA_BYTES = 256 * 1024;

type NormalizedRestartTarget =
  | { kind: "systemd"; unit?: string; isRoot?: boolean }
  | { kind: "compose"; projectName?: string; configFiles?: string[]; workdir?: string }
  | { kind: "custom"; command?: string | null };

interface RestartResolution {
  kind: RestartTargetKind;
  unit: string | null;
  project: string | null;
  command: string | null;
}

function normalizeRestartTarget(target: RestartTarget): NormalizedRestartTarget {
  return typeof target === "string" ? { kind: target } : target;
}

function childPath(repoPath: string, name: string): string {
  return repoPath.endsWith("/") ? `${repoPath}${name}` : `${repoPath}/${name}`;
}

async function findComposeFile(probe: FileProbe, repoPath: string): Promise<string | null> {
  for (const name of COMPOSE_FILES) {
    const candidate = childPath(repoPath, name);
    if (await probe.exists(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function composeProjectName(
  probe: FileProbe,
  composeFile: string,
  repoPath: string,
): Promise<string> {
  try {
    const text = await probe.read(composeFile, MAX_METADATA_BYTES);
    const parsed: unknown = parseYaml(text);
    if (isRecord(parsed) && typeof parsed.name === "string") {
      const name = parsed.name.trim();
      if (name !== "" && !name.includes("${")) {
        return name;
      }
    }
  } catch {
    // An unreadable or invalid compose file still identifies a compose project
    // by its directory; the build/restart command will report the real error.
  }

  const base = path.posix.basename(repoPath);
  return base === "" || base === "/" ? "app" : base;
}

function composeBaseCommand(config: ComposeConfig): string {
  const projectName = config.projectName.trim();
  if (projectName === "" || projectName.includes("\0")) {
    throw new UpdaterError("CONFIG_INVALID", "compose project name must be a non-empty value");
  }
  if (config.configFiles.length === 0) {
    throw new UpdaterError("CONFIG_INVALID", "compose configFiles must contain at least one path");
  }

  const workdir = assertSafeAbsolutePath(config.workdir, "compose workdir");
  const files = config.configFiles
    .map((file) => ` -f ${shellQuote(assertSafeAbsolutePath(file, "compose configFiles"))}`)
    .join("");

  return `docker compose -p ${shellQuote(projectName)}${files} --project-directory ${shellQuote(workdir)}`;
}

/** Builds the exact, safely quoted command that recreates a compose project. */
export function buildComposeRestartCommand(config: ComposeConfig): string {
  return `${composeBaseCommand(config)} up -d`;
}

function buildComposeBuildCommand(config: ComposeConfig): string {
  return `${composeBaseCommand(config)} build`;
}

/**
 * Returns explicit compose details from the restart target, or `null` when
 * the target is a bare `"compose"` and details should be inferred. Supplying
 * only part of the details is a configuration error.
 */
function composeConfigFromTarget(target: NormalizedRestartTarget): ComposeConfig | null {
  if (target.kind !== "compose") {
    return null;
  }

  const { projectName, configFiles, workdir } = target;
  const provided = [projectName, configFiles, workdir].filter(
    (value) => value !== undefined,
  ).length;
  if (provided === 0) {
    return null;
  }
  if (projectName === undefined || configFiles === undefined || workdir === undefined) {
    throw new UpdaterError(
      "CONFIG_INVALID",
      "compose restart target requires projectName, configFiles and workdir together",
    );
  }
  if (projectName.trim() === "" || configFiles.length === 0 || workdir.trim() === "") {
    throw new UpdaterError(
      "CONFIG_INVALID",
      "compose restart target requires a project name, config files and workdir",
    );
  }

  return { projectName, configFiles, workdir, buildServices: [] };
}

function packageHasBuildScript(content: string): boolean {
  try {
    const parsed: unknown = JSON.parse(content);
    if (!isRecord(parsed) || !isRecord(parsed.scripts)) {
      return false;
    }
    const script = parsed.scripts.build;
    return typeof script === "string" && script.trim() !== "";
  } catch {
    return false;
  }
}

async function inferBuildCommand(
  probe: FileProbe,
  repoPath: string,
  composeConfig: ComposeConfig | null,
): Promise<string | null> {
  if (composeConfig !== null) {
    return buildComposeBuildCommand(composeConfig);
  }

  const composeFile = await findComposeFile(probe, repoPath);
  if (composeFile !== null) {
    const projectName = await composeProjectName(probe, composeFile, repoPath);
    return buildComposeBuildCommand({
      projectName,
      configFiles: [composeFile],
      workdir: repoPath,
      buildServices: [],
    });
  }

  const packageJson = childPath(repoPath, "package.json");
  if (await probe.exists(packageJson)) {
    const content = await probe.read(packageJson, MAX_METADATA_BYTES);
    const hasLock =
      (await probe.exists(childPath(repoPath, "package-lock.json"))) ||
      (await probe.exists(childPath(repoPath, "npm-shrinkwrap.json")));
    const install = hasLock ? "npm ci" : "npm install";
    return packageHasBuildScript(content) ? `${install} && npm run build` : install;
  }

  const makefile = childPath(repoPath, "Makefile");
  if (await probe.exists(makefile)) {
    const content = await probe.read(makefile, MAX_METADATA_BYTES);
    if (/^build\s*:/m.test(content)) {
      return "make build";
    }
  }

  if (await probe.exists(childPath(repoPath, "go.mod"))) {
    return "go build ./...";
  }

  if (await probe.exists(childPath(repoPath, "pyproject.toml"))) {
    return "python3 -m pip install -e .";
  }

  return null;
}

async function inferRestart(
  probe: FileProbe,
  repoPath: string,
  target: NormalizedRestartTarget,
  composeConfig: ComposeConfig | null,
): Promise<RestartResolution> {
  switch (target.kind) {
    case "systemd": {
      const unit = target.unit?.trim() ?? "";
      if (target.unit !== undefined && unit === "") {
        throw new UpdaterError("CONFIG_INVALID", "systemd restart unit must not be empty");
      }
      if (unit === "") {
        return { kind: "systemd", unit: null, project: null, command: null };
      }
      if (unit.includes("\0")) {
        throw new UpdaterError("CONFIG_INVALID", "systemd restart unit must not contain NUL");
      }

      const prefix = target.isRoot === true ? "" : "sudo -n ";
      return {
        kind: "systemd",
        unit,
        project: null,
        command: `${prefix}systemctl restart ${shellQuote(unit)}`,
      };
    }

    case "compose": {
      if (composeConfig !== null) {
        return {
          kind: "compose",
          unit: null,
          project: composeConfig.projectName,
          command: buildComposeRestartCommand(composeConfig),
        };
      }

      const composeFile = await findComposeFile(probe, repoPath);
      if (composeFile === null) {
        return { kind: "compose", unit: null, project: null, command: null };
      }

      const projectName = await composeProjectName(probe, composeFile, repoPath);
      return {
        kind: "compose",
        unit: null,
        project: projectName,
        command: buildComposeRestartCommand({
          projectName,
          configFiles: [composeFile],
          workdir: repoPath,
          buildServices: [],
        }),
      };
    }

    case "custom": {
      const raw = target.command;
      const command = typeof raw === "string" ? raw.trim() : "";
      if (command.includes("\0")) {
        throw new UpdaterError("CONFIG_INVALID", "custom restart command must not contain NUL");
      }
      return {
        kind: "custom",
        unit: null,
        project: null,
        command: command === "" ? null : command,
      };
    }
  }
}

/**
 * Infers a git service config from repository contents. Build strategy priority
 * is compose, package.json, Makefile, go.mod, pyproject.toml; restart commands
 * come from the supplied target and are always shell-quoted.
 */
export async function inferGitConfig(
  probe: FileProbe,
  repo: GitRepoInfo,
  restartTarget: RestartTarget,
): Promise<GitConfig> {
  const repoPath = assertSafeAbsolutePath(repo.path, "repo path");
  const target = normalizeRestartTarget(restartTarget);
  const composeConfig = composeConfigFromTarget(target);
  const branch = repo.branch?.trim() ?? "";
  const remote = repo.remote?.trim() ?? "";

  const buildCommand = await inferBuildCommand(probe, repoPath, composeConfig);
  const restart = await inferRestart(probe, repoPath, target, composeConfig);

  return {
    repoPath,
    branch: branch === "" ? null : branch,
    remote: remote === "" ? null : remote,
    buildCommand,
    restartCommand: restart.command,
    restartKind: restart.kind,
    systemdUnit: restart.unit,
    composeProject: restart.project,
  };
}
