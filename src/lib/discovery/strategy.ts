import path from "node:path";
import { shellQuote } from "@/lib/domain/command";
import { buildComposeRestartCommand } from "@/lib/domain/restart";
import type { GitConfig } from "@/lib/domain/service-config";
import type { FileProbe, GitRepoInfo, RestartTarget } from "@/lib/discovery/types";

const COMPOSE_FILES = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];
const NPM_LOCK_FILES = ["package-lock.json", "npm-shrinkwrap.json"];
const BUILD_TARGET = /^build\s*:/m;

export { buildComposeRestartCommand };

export async function inferGitConfig(
  probe: FileProbe,
  repo: GitRepoInfo,
  restartTarget: RestartTarget | null,
): Promise<GitConfig> {
  const buildCommand = await inferBuildCommand(probe, repo.repoPath);
  const restart = resolveRestart(restartTarget);

  return {
    repoPath: repo.repoPath,
    branch: repo.branch ?? null,
    remote: repo.remote ?? null,
    buildCommand,
    restartCommand: restart.command,
    restartKind: restart.kind,
    systemdUnit: restart.systemdUnit,
    composeProject: restart.composeProject,
  };
}

async function inferBuildCommand(probe: FileProbe, repoPath: string): Promise<string | null> {
  for (const composeFile of COMPOSE_FILES) {
    if (await fileExists(probe, joinPath(repoPath, composeFile))) {
      return "docker compose build";
    }
  }

  const npmCommand = await inferNpmBuild(probe, repoPath);
  if (npmCommand !== null) {
    return npmCommand;
  }

  const makefile = await readOptional(probe, joinPath(repoPath, "Makefile"));
  if (makefile !== null && BUILD_TARGET.test(makefile)) {
    return "make build";
  }

  if (await fileExists(probe, joinPath(repoPath, "go.mod"))) {
    return "go build ./...";
  }

  if (await fileExists(probe, joinPath(repoPath, "pyproject.toml"))) {
    return "python3 -m pip install -e .";
  }

  return null;
}

async function inferNpmBuild(probe: FileProbe, repoPath: string): Promise<string | null> {
  const packageJson = await readOptional(probe, joinPath(repoPath, "package.json"));
  if (packageJson === null) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(packageJson);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || !isRecord(parsed.scripts)) {
    return null;
  }

  const buildScript = parsed.scripts.build;
  if (typeof buildScript !== "string" || buildScript.trim().length === 0) {
    return null;
  }

  let install = "npm install";
  for (const lockFile of NPM_LOCK_FILES) {
    if (await fileExists(probe, joinPath(repoPath, lockFile))) {
      install = "npm ci";
      break;
    }
  }

  return `${install} && npm run build`;
}

function resolveRestart(target: RestartTarget | null): {
  command: string | null;
  kind: GitConfig["restartKind"];
  systemdUnit: string | null;
  composeProject: string | null;
} {
  if (target === null) {
    return { command: null, kind: null, systemdUnit: null, composeProject: null };
  }

  switch (target.kind) {
    case "systemd": {
      const sudo = target.isRoot === true ? "" : "sudo -n ";
      return {
        command: `${sudo}systemctl restart ${shellQuote(target.unit)}`,
        kind: "systemd",
        systemdUnit: target.unit,
        composeProject: null,
      };
    }
    case "compose":
      return {
        command: buildComposeRestartCommand(target.config),
        kind: "compose",
        systemdUnit: null,
        composeProject: target.config.projectName,
      };
    case "custom": {
      const command = target.command.trim();
      return {
        command: command.length > 0 ? command : null,
        kind: "custom",
        systemdUnit: null,
        composeProject: null,
      };
    }
  }
}

async function readOptional(probe: FileProbe, filePath: string): Promise<string | null> {
  try {
    if (!(await probe.exists(filePath))) {
      return null;
    }
    return await probe.read(filePath);
  } catch {
    return null;
  }
}

async function fileExists(probe: FileProbe, filePath: string): Promise<boolean> {
  try {
    return await probe.exists(filePath);
  } catch {
    return false;
  }
}

function joinPath(repoPath: string, fileName: string): string {
  return path.posix.join(repoPath, fileName);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
