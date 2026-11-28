import path from "node:path";

import { assertSafeAbsolutePath } from "@/lib/domain/command";
import type { GitConfig } from "@/lib/domain/service-config";
import type { ServiceCandidate } from "@/lib/domain/types";

import { shouldIncludeSystemdUnit } from "./systemd";
import type { ContainerInfo, ComposeServiceInfo, GitRepoInfo, SystemdUnitInfo } from "./types";

/** Compose project data needed to build a candidate (scan output or a test). */
export interface ComposeCandidateInput {
  name: string;
  workdir: string;
  configFiles: string[];
  services: ComposeServiceInfo[];
}

/** A git repository with an optional pre-inferred config from `inferGitConfig`. */
export interface GitCandidateInput {
  repo: GitRepoInfo;
  config?: GitConfig;
}

export interface CandidatesInput {
  compose: ComposeCandidateInput[];
  containers: ContainerInfo[];
  systemd: SystemdUnitInfo[];
  git: GitCandidateInput[];
}

function isPathInside(candidate: string, parent: string): boolean {
  return candidate === parent || candidate.startsWith(parent === "/" ? "/" : `${parent}/`);
}

function safePath(value: string | null): string | null {
  if (value === null || value.trim() === "") {
    return null;
  }
  try {
    return assertSafeAbsolutePath(value, "candidate path");
  } catch {
    return null;
  }
}

function composeCandidate(
  input: ComposeCandidateInput,
  seenKeys: Set<string>,
  seenPaths: Set<string>,
): ServiceCandidate | null {
  const name = input.name.trim();
  if (name === "") {
    return null;
  }

  const workdir = safePath(input.workdir);
  if (workdir === null || seenKeys.has(`compose\u0000${name}`) || seenPaths.has(workdir)) {
    return null;
  }

  const configFiles: string[] = [];
  for (const file of input.configFiles) {
    const safe = safePath(file);
    if (safe !== null) {
      configFiles.push(safe);
    }
  }
  if (configFiles.length === 0) {
    return null;
  }

  const buildServices = [
    ...new Set(
      input.services
        .filter((service) => service.build && service.name.trim() !== "")
        .map((service) => service.name),
    ),
  ];

  seenKeys.add(`compose\u0000${name}`);
  seenPaths.add(workdir);

  return {
    type: "compose",
    name,
    identifier: name,
    path: workdir,
    config: {
      projectName: name,
      configFiles,
      workdir,
      buildServices,
    },
  };
}

function gitCandidate(
  input: GitCandidateInput,
  seenKeys: Set<string>,
  seenPaths: Set<string>,
): ServiceCandidate | null {
  const repoPath = safePath(input.repo.path);
  if (repoPath === null || seenKeys.has(`git\u0000${repoPath}`) || seenPaths.has(repoPath)) {
    return null;
  }

  const config: GitConfig = input.config ?? {
    repoPath,
    branch: input.repo.branch,
    remote: input.repo.remote,
    buildCommand: null,
    restartCommand: null,
    restartKind: null,
    systemdUnit: null,
    composeProject: null,
  };

  seenKeys.add(`git\u0000${repoPath}`);
  seenPaths.add(repoPath);

  return {
    type: "git",
    name: path.posix.basename(repoPath) || repoPath,
    identifier: repoPath,
    path: repoPath,
    config,
  };
}

function systemdCandidate(
  unit: SystemdUnitInfo,
  seenKeys: Set<string>,
  seenPaths: Set<string>,
): ServiceCandidate | null {
  if (!shouldIncludeSystemdUnit(unit)) {
    return null;
  }

  const workdir = safePath(unit.workingDirectory);
  if (workdir === null || seenKeys.has(`systemd\u0000${unit.unit}`) || seenPaths.has(workdir)) {
    return null;
  }

  seenKeys.add(`systemd\u0000${unit.unit}`);
  seenPaths.add(workdir);

  return {
    type: "systemd",
    name: unit.unit,
    identifier: unit.unit,
    path: workdir,
    config: {
      unit: unit.unit,
      repoPath: null,
      updateCommand: null,
    },
  };
}

function containerCandidate(
  container: ContainerInfo,
  seenKeys: Set<string>,
): ServiceCandidate | null {
  const name = container.name.trim();
  const image = container.image.trim();
  const composeProject = container.composeProject ?? container.labels["com.docker.compose.project"];
  if (name === "" || image === "" || (composeProject !== undefined && composeProject !== "")) {
    return null;
  }
  if (seenKeys.has(`container\u0000${name}`)) {
    return null;
  }

  seenKeys.add(`container\u0000${name}`);

  return {
    type: "container",
    name,
    identifier: name,
    path: null,
    config: {
      containerName: name,
      image,
    },
  };
}

/**
 * Pure deduplication over discovery output.
 *
 * - A Compose project owns its workdir: git/systemd entries at that path (or
 *   nested beneath it) do not become separate services.
 * - A systemd unit inside a git repository is represented by the git service
 *   only; the caller supplies the inferred systemd restart target in its config.
 * - Containers with a Compose label are skipped.
 * - Exact duplicate paths collapse with priority compose > git > systemd; a
 *   null path (standalone container) never collides.
 */
export function buildCandidates(input: CandidatesInput): ServiceCandidate[] {
  const seenKeys = new Set<string>();
  const seenPaths = new Set<string>();
  const candidates: ServiceCandidate[] = [];

  const compose = [...input.compose].sort(
    (a, b) => a.workdir.localeCompare(b.workdir) || a.name.localeCompare(b.name),
  );
  const composeWorkdirs = compose
    .map((project) => safePath(project.workdir))
    .filter((value): value is string => value !== null);
  const gitRepos = [...input.git].sort((a, b) => a.repo.path.localeCompare(b.repo.path));
  const gitPaths = gitRepos
    .map((entry) => safePath(entry.repo.path))
    .filter((value): value is string => value !== null);
  const systemd = [...input.systemd].sort((a, b) => a.unit.localeCompare(b.unit));
  const containers = [...input.containers].sort((a, b) => a.name.localeCompare(b.name));

  for (const project of compose) {
    const candidate = composeCandidate(project, seenKeys, seenPaths);
    if (candidate !== null) {
      candidates.push(candidate);
    }
  }

  for (const entry of gitRepos) {
    const repoPath = safePath(entry.repo.path);
    if (repoPath !== null && composeWorkdirs.some((workdir) => workdir === repoPath)) {
      continue;
    }
    const candidate = gitCandidate(entry, seenKeys, seenPaths);
    if (candidate !== null) {
      candidates.push(candidate);
    }
  }

  for (const unit of systemd) {
    const workdir = safePath(unit.workingDirectory);
    if (workdir !== null) {
      if (gitPaths.some((repoPath) => isPathInside(workdir, repoPath))) {
        continue;
      }
      if (composeWorkdirs.some((projectDir) => isPathInside(workdir, projectDir))) {
        continue;
      }
    }
    const candidate = systemdCandidate(unit, seenKeys, seenPaths);
    if (candidate !== null) {
      candidates.push(candidate);
    }
  }

  for (const container of containers) {
    const candidate = containerCandidate(container, seenKeys);
    if (candidate !== null) {
      candidates.push(candidate);
    }
  }

  return candidates;
}
