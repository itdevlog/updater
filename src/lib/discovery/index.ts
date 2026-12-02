import { UpdaterError } from "@/lib/errors";
import type { FileProbe, EnvironmentInfo, ScanCoverage, ScanResult } from "@/lib/discovery/types";
import type { ServiceCandidate, ServiceType } from "@/lib/domain/types";
import type { RestartTarget } from "@/lib/discovery/types";
import { inferGitConfig } from "@/lib/discovery/strategy";
import type {
  ExecContext,
  ExecOptions,
  ExecResult,
  LogSink,
  RemoteExecutor,
} from "@/lib/ssh/types";
import { buildCandidates, pickSystemdUnitForRepo } from "./candidates";
import type { GitCandidateSource } from "./candidates";
import { discoverCompose } from "./compose";
import { discoverContainers } from "./containers";
import { discoverEnvironment, DISCOVERY_MAX_FILE_BYTES } from "./environment";
import { discoverGitRepositories } from "./git";
import { discoverSystemd } from "./systemd";

export * from "./candidates";
export * from "./compose";
export * from "./containers";
export * from "./environment";
export * from "./git";
export * from "./persist";
export * from "./systemd";
export * from "./types";

export interface ScanOptions {
  scanRoots: string[];
  scanMaxDepth: number;
}

export interface ScanDependencies {
  buildCandidates?: typeof buildCandidates;
}

class DeadlineExecutor implements RemoteExecutor {
  constructor(
    private readonly inner: RemoteExecutor,
    private readonly deadline: number,
  ) {}

  get isRoot(): boolean {
    return this.inner.isRoot;
  }

  exec(command: string, options?: ExecOptions): Promise<ExecResult> {
    const remaining = this.remaining();
    if (remaining === null) {
      return Promise.reject(deadlineError());
    }

    return this.inner.exec(command, bounded(options, remaining));
  }

  stream(command: string, sink: LogSink, options?: ExecOptions): Promise<ExecResult> {
    const remaining = this.remaining();
    if (remaining === null) {
      return Promise.reject(deadlineError());
    }

    return this.inner.stream(command, sink, bounded(options, remaining));
  }

  readFile(remotePath: string, maxBytes?: number): Promise<string> {
    const remaining = this.remaining();
    if (remaining === null) {
      return Promise.reject(deadlineError());
    }

    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(deadlineError()), remaining);
      this.inner.readFile(remotePath, maxBytes).then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  close(): void {
    this.inner.close();
  }

  private remaining(): number | null {
    const remaining = this.deadline - Date.now();
    return remaining > 0 ? remaining : null;
  }
}

function bounded(options: ExecOptions | undefined, remaining: number): ExecOptions {
  return {
    ...options,
    timeoutMs: Math.max(1, Math.min(options?.timeoutMs ?? remaining, remaining)),
  };
}

function deadlineError(): UpdaterError {
  return new UpdaterError("COMMAND_TIMEOUT", "Discovery scan exceeded its time budget");
}

class ExecutorFileProbe implements FileProbe {
  private readonly cache = new Map<string, Promise<string>>();

  constructor(private readonly ctx: ExecContext) {}

  async exists(filePath: string): Promise<boolean> {
    try {
      await this.read(filePath);
      return true;
    } catch {
      return false;
    }
  }

  read(filePath: string): Promise<string> {
    const cached = this.cache.get(filePath);
    if (cached !== undefined) {
      return cached;
    }

    const pending = this.ctx.executor.readFile(filePath, DISCOVERY_MAX_FILE_BYTES);
    this.cache.set(filePath, pending);
    return pending;
  }
}

/**
 * Runs every discovery step against one SSH session. Each step owns its
 * coverage and warning, so a failed Docker, systemd, or git probe never
 * discards the rest of the scan result.
 */
export async function scanServer(
  ctx: ExecContext,
  options: ScanOptions,
  dependencies: ScanDependencies = {},
): Promise<ScanResult> {
  const warnings: string[] = [];
  const dedupe = dependencies.buildCandidates ?? buildCandidates;
  let environment: Partial<EnvironmentInfo> | undefined;
  const deadline = Date.now() + Math.max(1, ctx.timeoutMs);
  const scanCtx: ExecContext = {
    ...ctx,
    executor: new DeadlineExecutor(ctx.executor, deadline),
  };

  try {
    const result = await discoverEnvironment(scanCtx);
    environment = result.info;
    warnings.push(...result.warnings);
  } catch (error) {
    warnings.push(`environment: discovery failed: ${errorMessage(error)}`);
  }

  let composeStep;
  try {
    composeStep = await discoverCompose(scanCtx);
  } catch (error) {
    warnings.push(`compose: discovery failed: ${errorMessage(error)}`);
    composeStep = failedStep<never>("compose");
  }
  warnings.push(...composeStep.warnings);

  let containerStep;
  try {
    containerStep = await discoverContainers(scanCtx);
  } catch (error) {
    warnings.push(`container: discovery failed: ${errorMessage(error)}`);
    containerStep = failedStep<never>("container");
  }
  warnings.push(...containerStep.warnings);

  let systemdStep;
  try {
    systemdStep = await discoverSystemd(scanCtx);
  } catch (error) {
    warnings.push(`systemd: discovery failed: ${errorMessage(error)}`);
    systemdStep = failedStep<never>("systemd");
  }
  warnings.push(...systemdStep.warnings);

  let gitStep;
  try {
    gitStep = await discoverGitRepositories(scanCtx, options);
  } catch (error) {
    warnings.push(`git: discovery failed: ${errorMessage(error)}`);
    gitStep = failedStep<never>("git");
  }
  warnings.push(...gitStep.warnings);

  const probe = new ExecutorFileProbe(scanCtx);
  const gitSources: GitCandidateSource[] = [];
  for (const repo of gitStep.repos) {
    const restartUnit = pickSystemdUnitForRepo(systemdStep.units, repo.repoPath);
    const restartTarget: RestartTarget | null =
      restartUnit === null
        ? null
        : { kind: "systemd", unit: restartUnit.unit, isRoot: scanCtx.isRoot };

    try {
      const config = await inferGitConfig(probe, repo, restartTarget);
      gitSources.push({ ...repo, config });
    } catch (error) {
      warnings.push(`git: strategy inference failed for ${repo.repoPath}: ${errorMessage(error)}`);
      gitSources.push(repo);
    }
  }

  let candidates: ServiceCandidate[];
  let coverage: ScanResult["coverage"];
  try {
    candidates = dedupe({
      compose: composeStep.projects,
      containers: containerStep.containers,
      systemd: systemdStep.units,
      git: gitSources,
      isRoot: scanCtx.isRoot,
    });
    coverage = {
      compose: composeStep.coverage,
      container: containerStep.coverage,
      systemd: systemdStep.coverage,
      git: gitStep.coverage,
    };
  } catch (error) {
    warnings.push(`discovery: candidate deduplication failed: ${errorMessage(error)}`);
    candidates = [];
    coverage = {
      compose: { ...composeStep.coverage, status: "failed" },
      container: { ...containerStep.coverage, status: "failed" },
      systemd: { ...systemdStep.coverage, status: "failed" },
      git: { ...gitStep.coverage, status: "failed" },
    };
  }

  return {
    candidates,
    coverage,
    warnings,
    ...(environment === undefined ? {} : { environment }),
  };
}

interface FailedStep<T> {
  projects: T[];
  containers: T[];
  units: T[];
  repos: T[];
  coverage: ScanCoverage;
  warnings: string[];
}

function failedStep<T>(type: ServiceType): FailedStep<T> {
  return {
    projects: [],
    containers: [],
    units: [],
    repos: [],
    coverage: { status: "failed" },
    warnings: [`${type}: discovery step did not run`],
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
