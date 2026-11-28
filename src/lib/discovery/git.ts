import path from "node:path";

import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import { UpdaterError } from "@/lib/errors";
import type { ExecContext } from "@/lib/ssh/types";

import { runDiscoveryCommand } from "./exec";
import type { GitRepoInfo } from "./types";

const FIND_MAX_BYTES = 512 * 1024;
const MAX_SCAN_DEPTH = 64;

export interface GitScanOptions {
  scanRoots: string[];
  scanMaxDepth: number;
}

export interface GitDiscovery {
  repos: GitRepoInfo[];
  warnings: string[];
}

function errorText(error: unknown): string {
  if (error instanceof UpdaterError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function findCommand(roots: string[], depth: number): string {
  const quotedRoots = roots.map((root) => shellQuote(root)).join(" ");
  return `find ${quotedRoots} -maxdepth ${depth} \\( -name .git \\( -type d -o -type f \\) \\) -prune -print 2>/dev/null || true`;
}

async function gitValue(ctx: ExecContext, repoPath: string, args: string): Promise<string | null> {
  try {
    const result = await runDiscoveryCommand(ctx, `git -C ${shellQuote(repoPath)} ${args}`);
    if (result.code !== 0) {
      return null;
    }
    const text = result.stdout.trim();
    return text === "" ? null : text;
  } catch {
    return null;
  }
}

function normalizeBranch(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  return value === "HEAD" ? null : value;
}

async function readRepo(ctx: ExecContext, repoPath: string): Promise<GitRepoInfo> {
  const branch = normalizeBranch(await gitValue(ctx, repoPath, "rev-parse --abbrev-ref HEAD"));
  const remote = await gitValue(ctx, repoPath, "config --get remote.origin.url");
  const head = await gitValue(ctx, repoPath, "rev-parse HEAD");
  const upstream = await gitValue(
    ctx,
    repoPath,
    "rev-parse --abbrev-ref --symbolic-full-name '@{u}'",
  );

  return { path: repoPath, branch, remote, head, upstream };
}

/**
 * Finds `.git` directories and worktree files under the configured roots with
 * the configured depth, then reads branch/remote/HEAD/upstream metadata for
 * each repository. Nested repositories with different paths stay separate.
 */
export async function discoverGitRepositories(
  ctx: ExecContext,
  options: GitScanOptions,
): Promise<GitDiscovery> {
  const warnings: string[] = [];
  const roots: string[] = [];

  for (const root of options.scanRoots) {
    try {
      const safe = assertSafeAbsolutePath(root, "git scan root");
      if (!roots.includes(safe)) {
        roots.push(safe);
      }
    } catch (error) {
      warnings.push(`git scan root "${root}" ignored: ${errorText(error)}`);
    }
  }

  if (roots.length === 0) {
    return { repos: [], warnings };
  }

  const rawDepth = Number(options.scanMaxDepth);
  const depth =
    Number.isFinite(rawDepth) && rawDepth >= 1 ? Math.min(Math.floor(rawDepth), MAX_SCAN_DEPTH) : 1;

  const result = await runDiscoveryCommand(ctx, findCommand(roots, depth), FIND_MAX_BYTES);
  if (result.code !== 0) {
    throw new UpdaterError("COMMAND_FAILED", `find failed with exit code ${result.code}`);
  }

  const repoPaths = new Set<string>();
  for (const rawLine of result.stdout.split(/\r?\n/)) {
    const marker = rawLine.trim();
    if (marker === "" || path.posix.basename(marker) !== ".git") {
      continue;
    }
    try {
      repoPaths.add(assertSafeAbsolutePath(path.posix.dirname(marker), "git repository path"));
    } catch (error) {
      warnings.push(`git repository "${marker}" ignored: ${errorText(error)}`);
    }
  }

  const repos: GitRepoInfo[] = [];
  for (const repoPath of [...repoPaths].sort()) {
    repos.push(await readRepo(ctx, repoPath));
  }

  return { repos, warnings };
}
