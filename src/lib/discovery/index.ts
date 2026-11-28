import type { ExecContext } from "@/lib/ssh/types";
import { UpdaterError } from "@/lib/errors";

import { buildCandidates, type GitCandidateInput } from "./candidates";
import { discoverCompose, type DiscoveredComposeProject } from "./compose";
import { discoverContainers } from "./containers";
import { scanEnvironment, type EnvironmentScan } from "./environment";
import { executorFileProbe } from "./file-probe";
import { discoverGitRepositories } from "./git";
import { discoverSystemd } from "./systemd";
import { inferGitConfig } from "./strategy";
import type {
  ContainerInfo,
  GitRepoInfo,
  RestartTarget,
  ScanResult,
  ScanSteps,
  SystemdUnitInfo,
} from "./types";

export * from "./types";
export * from "./candidates";
export * from "./compose";
export * from "./containers";
export * from "./environment";
export * from "./exec";
export * from "./file-probe";
export * from "./git";
export * from "./persist";
export * from "./systemd";
export * from "./strategy";

export interface ScanOptions {
  scanRoots: string[];
  scanMaxDepth: number;
}

function errorText(error: unknown): string {
  if (error instanceof UpdaterError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function stepWarning(step: string, error: unknown): string {
  return `${step} discovery failed: ${errorText(error)}`;
}

function rethrowIfAborted(ctx: ExecContext, error: unknown): void {
  if (ctx.signal.aborted) {
    throw error;
  }
}

function isPathInside(candidate: string, parent: string): boolean {
  return candidate === parent || candidate.startsWith(parent === "/" ? "/" : `${parent}/`);
}

function bestRepoFor(workdir: string, repos: GitRepoInfo[]): string | null {
  let best: string | null = null;
  for (const repo of repos) {
    if (isPathInside(workdir, repo.path) && (best === null || repo.path.length > best.length)) {
      best = repo.path;
    }
  }
  return best;
}

/**
 * Infers a git service config for each repository, choosing the restart target
 * from the deduplication rules: a systemd unit inside the repository wins,
 * otherwise a Compose file in the repository is used. Compose-owned repos are
 * left without inference because they never become git candidates.
 */
async function inferGitCandidates(
  ctx: ExecContext,
  repos: GitRepoInfo[],
  compose: DiscoveredComposeProject[],
  systemd: SystemdUnitInfo[],
  warnings: string[],
): Promise<GitCandidateInput[]> {
  const probe = executorFileProbe(ctx);
  const composeWorkdirs = new Set(compose.map((project) => project.workdir));
  const sortedUnits = [...systemd].sort((a, b) => a.unit.localeCompare(b.unit));
  const results: GitCandidateInput[] = [];

  for (const repo of repos) {
    if (composeWorkdirs.has(repo.path)) {
      results.push({ repo });
      continue;
    }

    const unit = sortedUnits.find((candidate) => {
      const workdir = candidate.workingDirectory;
      return workdir !== null && bestRepoFor(workdir, repos) === repo.path;
    });

    const target: RestartTarget =
      unit === undefined
        ? { kind: "compose" }
        : { kind: "systemd", unit: unit.unit, isRoot: ctx.isRoot };

    try {
      const config = await inferGitConfig(probe, repo, target);
      results.push({ repo, config });
    } catch (error) {
      rethrowIfAborted(ctx, error);
      warnings.push(`git ${repo.path}: strategy inference failed: ${errorText(error)}`);
      results.push({ repo });
    }
  }

  return results;
}

/**
 * Runs the discovery steps from spec 7.1 in one SSH session. Each step is
 * isolated: failures and unavailable tools become warnings, while the scan
 * still returns everything it could discover. A failed Compose/container step
 * is never reported as an empty successful result.
 */
export async function scanServer(ctx: ExecContext, options: ScanOptions): Promise<ScanResult> {
  const warnings: string[] = [];
  const steps: ScanSteps = {
    compose: false,
    containers: false,
    systemd: false,
    git: false,
  };

  let environmentScan: EnvironmentScan;
  try {
    environmentScan = await scanEnvironment(ctx);
    warnings.push(...environmentScan.warnings);
  } catch (error) {
    rethrowIfAborted(ctx, error);
    warnings.push(stepWarning("environment", error));
    environmentScan = {
      environment: {
        os: null,
        dockerVersion: null,
        composeVersion: null,
        systemdAvailable: false,
        aptAvailable: false,
      },
      dockerAvailable: false,
      composeAvailable: false,
      warnings: [],
    };
  }

  const probe = executorFileProbe(ctx);

  let compose: DiscoveredComposeProject[] = [];
  if (environmentScan.dockerAvailable && environmentScan.composeAvailable) {
    try {
      const discovery = await discoverCompose(ctx, probe);
      compose = discovery.projects;
      warnings.push(...discovery.warnings);
      steps.compose = discovery.complete;
    } catch (error) {
      rethrowIfAborted(ctx, error);
      warnings.push(stepWarning("compose", error));
    }
  }

  let containers: ContainerInfo[] = [];
  if (environmentScan.dockerAvailable) {
    try {
      containers = await discoverContainers(ctx);
      steps.containers = true;
    } catch (error) {
      rethrowIfAborted(ctx, error);
      warnings.push(stepWarning("container", error));
    }
  }

  let systemd: SystemdUnitInfo[] = [];
  if (environmentScan.environment.systemdAvailable) {
    try {
      const discovery = await discoverSystemd(ctx);
      systemd = discovery.units;
      warnings.push(...discovery.warnings);
      steps.systemd = discovery.complete;
    } catch (error) {
      rethrowIfAborted(ctx, error);
      warnings.push(stepWarning("systemd", error));
    }
  }

  let git: GitRepoInfo[] = [];
  try {
    const discovery = await discoverGitRepositories(ctx, options);
    git = discovery.repos;
    warnings.push(...discovery.warnings);
    steps.git = discovery.complete;
  } catch (error) {
    rethrowIfAborted(ctx, error);
    warnings.push(stepWarning("git", error));
  }

  const gitCandidates = await inferGitCandidates(ctx, git, compose, systemd, warnings);
  const candidates = buildCandidates({ compose, containers, systemd, git: gitCandidates });

  return {
    candidates,
    warnings,
    environment: environmentScan.environment,
    steps,
  };
}
