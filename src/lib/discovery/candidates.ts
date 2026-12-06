import path from "node:path";
import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import type { GitConfig } from "@/lib/domain/service-config";
import type { ServiceCandidate } from "@/lib/domain/types";
import type {
  ComposeProjectInfo,
  ContainerInfo,
  GitRepoInfo,
  SystemdUnitInfo,
} from "@/lib/discovery/types";
import { torrServerConfig, torrServerWorkingDirectory } from "./torrserver";

const SYSTEM_PATH_ROOTS = ["/usr", "/lib", "/etc"];

export type ComposeCandidateSource = ComposeProjectInfo & {
  buildServices?: string[];
};

export type GitCandidateSource = GitRepoInfo & {
  /** Fully inferred config, when the scanner already ran `inferGitConfig`. */
  config?: GitConfig;
  /** Build command inferred without a restart target. */
  buildCommand?: string | null;
};

export type SystemdCandidateSource = SystemdUnitInfo & {
  workingDirectory: string | null;
  fragmentPath?: string | null;
  /** Parsed `ExecStart` executable and service user from `systemctl show`. */
  execStart?: string | null;
  user?: string | null;
};

export interface CandidateSources {
  compose: readonly ComposeCandidateSource[];
  containers: readonly ContainerInfo[];
  systemd: readonly SystemdCandidateSource[];
  git: readonly GitCandidateSource[];
  isRoot?: boolean;
}

/**
 * Pure deduplication and candidate construction. Compose owns its exact
 * workdir, a systemd unit inside a git repo becomes that repo's restart target,
 * compose-labelled containers are skipped, and monorepo parents survive.
 */
export function buildCandidates(input: CandidateSources): ServiceCandidate[] {
  const compose = buildComposeCandidates(input.compose);
  const composeWorkdirs = new Set(
    compose.map((candidate) => candidate.path).filter((value): value is string => value !== null),
  );

  const gitSources = dedupeGitSources(input.git);
  const includedGit = gitSources.filter((source) => !composeWorkdirs.has(source.repoPath));
  const allRepoPaths = [...gitSources.map((source) => source.repoPath)].sort(bySpecificity);

  const systemdByRepo = new Map<string, SystemdCandidateSource[]>();
  const standaloneSystemd: SystemdCandidateSource[] = [];

  for (const unit of input.systemd) {
    const workingDirectory = effectiveWorkingDirectory(unit);
    if (workingDirectory === null || isSystemPath(workingDirectory)) {
      continue;
    }

    const withDirectory = { ...unit, workingDirectory };
    const repoPath = matchingRepoPath(workingDirectory, allRepoPaths);
    if (repoPath !== null) {
      const units = systemdByRepo.get(repoPath) ?? [];
      units.push(withDirectory);
      systemdByRepo.set(repoPath, units);
      continue;
    }

    standaloneSystemd.push(withDirectory);
  }

  const git = buildGitCandidates(includedGit, systemdByRepo, input.isRoot === true);
  const systemd = buildSystemdCandidates(standaloneSystemd);
  const containers = buildContainerCandidates(input.containers);

  return [...compose, ...git, ...systemd, ...containers];
}

/** Returns the deterministic restart target for a repo, if a unit lives inside it. */
export function pickSystemdUnitForRepo<T extends SystemdCandidateSource>(
  units: readonly T[],
  repoPath: string,
): T | null {
  const normalizedRepo = normalizePath(repoPath);
  if (normalizedRepo === null) {
    return null;
  }

  const matches = units.filter((unit) => {
    const workingDirectory = normalizePath(unit.workingDirectory);
    return workingDirectory !== null && isInside(workingDirectory, normalizedRepo);
  });

  matches.sort((left, right) => compareStrings(left.unit, right.unit));
  return matches[0] ?? null;
}

function buildComposeCandidates(
  sources: readonly ComposeCandidateSource[],
): Extract<ServiceCandidate, { type: "compose" }>[] {
  const byIdentifier = new Map<string, Extract<ServiceCandidate, { type: "compose" }>>();

  for (const source of sources) {
    const name = source.name.trim();
    const workdir = normalizePath(source.workdir);
    const configFiles = normalizePaths(source.configFiles);
    if (name.length === 0 || workdir === null || configFiles.length === 0) {
      continue;
    }

    if (!byIdentifier.has(name)) {
      byIdentifier.set(name, {
        type: "compose",
        name,
        identifier: name,
        path: workdir,
        config: {
          projectName: name,
          configFiles,
          workdir,
          buildServices: [...(source.buildServices ?? [])],
        },
      });
    }
  }

  return [...byIdentifier.values()].sort((left, right) =>
    compareStrings(left.identifier, right.identifier),
  );
}

function dedupeGitSources(sources: readonly GitCandidateSource[]): GitCandidateSource[] {
  const byPath = new Map<string, GitCandidateSource>();

  for (const source of sources) {
    const repoPath = normalizePath(source.repoPath);
    if (repoPath !== null && !byPath.has(repoPath)) {
      byPath.set(repoPath, { ...source, repoPath });
    }
  }

  return [...byPath.values()].sort((left, right) => compareStrings(left.repoPath, right.repoPath));
}

function buildGitCandidates(
  sources: readonly GitCandidateSource[],
  systemdByRepo: Map<string, SystemdCandidateSource[]>,
  isRoot: boolean,
): Extract<ServiceCandidate, { type: "git" }>[] {
  return sources
    .map((source): Extract<ServiceCandidate, { type: "git" }> => {
      const restartUnit = pickRestartUnit(systemdByRepo.get(source.repoPath) ?? []);
      const config = source.config ?? baseGitConfig(source);
      const restart =
        restartUnit === null
          ? {
              restartCommand: config.restartCommand,
              restartKind: config.restartKind,
              systemdUnit: config.systemdUnit,
              composeProject: config.composeProject,
            }
          : restartTarget(restartUnit, isRoot);

      return {
        type: "git",
        name: path.posix.basename(source.repoPath) || source.repoPath,
        identifier: source.repoPath,
        path: source.repoPath,
        config: {
          ...config,
          repoPath: source.repoPath,
          restartCommand: restart.restartCommand,
          restartKind: restart.restartKind,
          systemdUnit: restart.systemdUnit,
          composeProject: restart.composeProject,
        },
      };
    })
    .sort((left, right) => compareStrings(left.identifier, right.identifier));
}

function baseGitConfig(source: GitCandidateSource): GitConfig {
  return {
    repoPath: source.repoPath,
    branch: source.branch,
    remote: source.remote,
    buildCommand: source.buildCommand ?? null,
    restartCommand: null,
    restartKind: null,
    systemdUnit: null,
    composeProject: null,
  };
}

function restartTarget(
  unit: SystemdCandidateSource | null,
  isRoot: boolean,
): Pick<GitConfig, "restartCommand" | "restartKind" | "systemdUnit" | "composeProject"> {
  if (unit === null) {
    return {
      restartCommand: null,
      restartKind: null,
      systemdUnit: null,
      composeProject: null,
    };
  }

  const sudo = isRoot ? "" : "sudo -n ";
  return {
    restartCommand: `${sudo}systemctl restart ${shellQuote(unit.unit)}`,
    restartKind: "systemd",
    systemdUnit: unit.unit,
    composeProject: null,
  };
}

function pickRestartUnit(units: readonly SystemdCandidateSource[]): SystemdCandidateSource | null {
  const sorted = [...units].sort((left, right) => compareStrings(left.unit, right.unit));
  return sorted[0] ?? null;
}

function buildSystemdCandidates(
  sources: readonly SystemdCandidateSource[],
): Extract<ServiceCandidate, { type: "systemd" }>[] {
  const byIdentifier = new Map<string, Extract<ServiceCandidate, { type: "systemd" }>>();

  for (const source of sources) {
    const unit = source.unit.trim();
    const workingDirectory = effectiveWorkingDirectory(source);
    if (unit.length === 0 || workingDirectory === null) {
      continue;
    }

    if (!byIdentifier.has(unit)) {
      byIdentifier.set(unit, {
        type: "systemd",
        name: unit,
        identifier: unit,
        path: workingDirectory,
        config: torrServerConfig({
          unit,
          execStart: source.execStart ?? null,
          user: source.user ?? null,
        }) ?? {
          unit,
          repoPath: null,
          updateCommand: null,
          versionCommand: null,
          latestVersionCommand: null,
        },
      });
    }
  }

  return [...byIdentifier.values()].sort((left, right) =>
    compareStrings(left.identifier, right.identifier),
  );
}

function buildContainerCandidates(
  sources: readonly ContainerInfo[],
): Extract<ServiceCandidate, { type: "container" }>[] {
  const byIdentifier = new Map<string, Extract<ServiceCandidate, { type: "container" }>>();

  for (const source of sources) {
    const name = source.name.trim();
    if (name.length === 0 || source.composeProject !== null || source.image.trim().length === 0) {
      continue;
    }

    if (!byIdentifier.has(name)) {
      byIdentifier.set(name, {
        type: "container",
        name,
        identifier: name,
        path: null,
        config: {
          containerName: name,
          image: source.image,
        },
      });
    }
  }

  return [...byIdentifier.values()].sort((left, right) =>
    compareStrings(left.identifier, right.identifier),
  );
}

function effectiveWorkingDirectory(source: SystemdCandidateSource): string | null {
  return (
    normalizePath(source.workingDirectory) ?? torrServerWorkingDirectory(source.execStart ?? null)
  );
}

function matchingRepoPath(workingDirectory: string, repoPaths: string[]): string | null {
  for (const repoPath of repoPaths) {
    if (isInside(workingDirectory, repoPath)) {
      return repoPath;
    }
  }

  return null;
}

function isInside(value: string, parent: string): boolean {
  return value === parent || value.startsWith(`${parent}/`);
}

function bySpecificity(left: string, right: string): number {
  if (left.length !== right.length) {
    return right.length - left.length;
  }

  return compareStrings(left, right);
}

function normalizePaths(values: readonly string[]): string[] {
  const result: string[] = [];

  for (const value of values) {
    const normalized = normalizePath(value);
    if (normalized !== null && !result.includes(normalized)) {
      result.push(normalized);
    }
  }

  return result;
}

function normalizePath(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value.trim().length === 0) {
    return null;
  }

  const normalized = stripTrailingSlash(path.posix.normalize(value.trim()));
  try {
    return assertSafeAbsolutePath(normalized, "discovery path");
  } catch {
    return null;
  }
}

function stripTrailingSlash(value: string): string {
  return value.length > 1 ? value.replace(/\/+$/, "") : value;
}

function isSystemPath(workingDirectory: string): boolean {
  return SYSTEM_PATH_ROOTS.some(
    (prefix) => workingDirectory === prefix || workingDirectory.startsWith(`${prefix}/`),
  );
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
