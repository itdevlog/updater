import path from "node:path";
import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import { parseGitStatus } from "@/lib/discovery/parsers/git";
import type { GitRepoInfo, ScanCoverage } from "@/lib/discovery/types";
import type { ExecContext } from "@/lib/ssh/types";
import { discoveryCommand, discoveryExecOptions } from "./environment";

const MAX_GIT_OUTPUT_BYTES = 1024 * 1024;

export interface GitDiscoveryOptions {
  scanRoots: string[];
  scanMaxDepth: number;
}

export interface GitDiscovery {
  repos: GitRepoInfo[];
  coverage: ScanCoverage;
  warnings: string[];
}

/**
 * Finds `.git` directories and worktree/submodule `.git` files under every
 * configured root, then reads branch, remote, HEAD, and dirty state. A failed
 * root makes the whole git result partial so persistence never marks services
 * in that root missing.
 */
export async function discoverGitRepositories(
  ctx: ExecContext,
  options: GitDiscoveryOptions,
): Promise<GitDiscovery> {
  const warnings: string[] = [];
  const depth = normalizeDepth(options.scanMaxDepth);
  const roots = normalizeRoots(options.scanRoots, warnings);
  const successfulRoots: string[] = [];
  const repoPaths = new Set<string>();

  if (roots.valid.length === 0) {
    warnings.push(
      options.scanRoots.length === 0
        ? "git: no scan roots are configured"
        : "git: no valid scan roots are available",
    );
    return { repos: [], coverage: { status: "failed" }, warnings };
  }

  let partial = roots.invalid > 0;

  for (const root of roots.valid) {
    try {
      const result = await ctx.executor.exec(
        discoveryCommand(buildFindCommand(root, depth)),
        discoveryExecOptions(ctx, MAX_GIT_OUTPUT_BYTES),
      );

      if (result.code !== 0) {
        warnings.push(
          `git: scanning ${root} failed with exit code ${result.code}${
            result.stderr.trim().length > 0 ? `: ${result.stderr.trim()}` : ""
          }`,
        );
        continue;
      }

      if (result.truncated === true) {
        partial = true;
        warnings.push(`git: find output under ${root} was truncated`);
      }

      successfulRoots.push(root);
      for (const line of result.stdout.split(/\r?\n/)) {
        const gitEntry = line.trim();
        if (gitEntry.length === 0 || path.posix.basename(gitEntry) !== ".git") {
          continue;
        }
        repoPaths.add(normalizeRepoPath(path.posix.dirname(gitEntry)));
      }
    } catch (error) {
      warnings.push(`git: scanning ${root} failed: ${errorMessage(error)}`);
    }
  }

  if (successfulRoots.length !== roots.valid.length) {
    partial = true;
  }

  const repos: GitRepoInfo[] = [];

  for (const repoPath of [...repoPaths].sort()) {
    const read = await readRepository(ctx, repoPath, warnings);
    if (read.truncated) {
      partial = true;
    }
    if (read.repo === null) {
      partial = true;
      continue;
    }
    repos.push(read.repo);
  }

  if (partial) {
    return {
      repos,
      coverage: { status: "partial", roots: successfulRoots },
      warnings,
    };
  }

  return {
    repos,
    coverage: { status: "complete", roots: successfulRoots },
    warnings,
  };
}

function buildFindCommand(root: string, depth: number): string {
  return [
    "find",
    shellQuote(root),
    "-maxdepth",
    String(depth),
    "\\(",
    "-name",
    ".git",
    "-type",
    "d",
    "-o",
    "-name",
    ".git",
    "-type",
    "f",
    "\\)",
    "-prune",
    "-print",
  ].join(" ");
}

interface RepoRead {
  repo: GitRepoInfo | null;
  truncated: boolean;
}

async function readRepository(
  ctx: ExecContext,
  repoPath: string,
  warnings: string[],
): Promise<RepoRead> {
  try {
    const statusResult = await ctx.executor.exec(
      discoveryCommand(`git -C ${shellQuote(repoPath)} status --porcelain=v1 --branch`),
      discoveryExecOptions(ctx, MAX_GIT_OUTPUT_BYTES),
    );

    if (statusResult.code !== 0) {
      warnings.push(
        `git: status for ${repoPath} failed with exit code ${statusResult.code}${
          statusResult.stderr.trim().length > 0 ? `: ${statusResult.stderr.trim()}` : ""
        }`,
      );
      return { repo: null, truncated: false };
    }

    let truncated = statusResult.truncated === true;
    if (truncated) {
      warnings.push(`git: status output for ${repoPath} was truncated`);
    }

    const status = parseGitStatus(statusResult.stdout);
    const remote = await readOptionalOutput(
      ctx,
      `git -C ${shellQuote(repoPath)} remote get-url origin`,
      warnings,
      repoPath,
    );
    const head = await readOptionalOutput(
      ctx,
      `git -C ${shellQuote(repoPath)} rev-parse HEAD`,
      warnings,
      repoPath,
    );
    truncated = truncated || remote.truncated || head.truncated;

    return {
      repo: {
        repoPath,
        branch: status.branch,
        dirty: status.dirty,
        remote: remote.value,
        head: head.value,
      },
      truncated,
    };
  } catch (error) {
    warnings.push(`git: inspecting ${repoPath} failed: ${errorMessage(error)}`);
    return { repo: null, truncated: false };
  }
}

async function readOptionalOutput(
  ctx: ExecContext,
  command: string,
  warnings: string[],
  repoPath: string,
): Promise<{ value: string | null; truncated: boolean }> {
  try {
    const result = await ctx.executor.exec(
      discoveryCommand(command),
      discoveryExecOptions(ctx, MAX_GIT_OUTPUT_BYTES),
    );
    if (result.code !== 0) {
      return { value: null, truncated: result.truncated === true };
    }

    if (result.truncated === true) {
      warnings.push(`git: metadata output for ${repoPath} was truncated`);
    }

    const value = result.stdout.trim();
    return { value: value.length > 0 ? value : null, truncated: result.truncated === true };
  } catch (error) {
    warnings.push(`git: metadata for ${repoPath} failed: ${errorMessage(error)}`);
    return { value: null, truncated: false };
  }
}

function normalizeRoots(
  scanRoots: string[],
  warnings: string[],
): { valid: string[]; invalid: number } {
  const valid: string[] = [];
  let invalid = 0;

  for (const root of scanRoots) {
    const normalized = normalizeRepoPath(root.trim());
    try {
      assertSafeAbsolutePath(normalized, "scan root");
    } catch {
      invalid += 1;
      warnings.push(`git: ignoring invalid scan root ${JSON.stringify(root)}`);
      continue;
    }

    if (!valid.includes(normalized)) {
      valid.push(normalized);
    }
  }

  return { valid, invalid };
}

function normalizeRepoPath(value: string): string {
  const normalized = path.posix.normalize(value);
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

function normalizeDepth(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(Math.floor(value), 64));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
