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
  /** False when the root scan failed or could not cover every configured root. */
  complete: boolean;
}

function errorText(error: unknown): string {
  if (error instanceof UpdaterError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

function findCommand(roots: string[], depth: number): string {
  const quotedRoots = roots.map((root) => shellQuote(root)).join(" ");
  return `find ${quotedRoots} -maxdepth ${depth} \\( -name .git \\( -type d -o -type f \\) \\) -prune -print`;
}

interface GitValueResult {
  value: string | null;
  error: string | null;
}

async function gitValue(
  ctx: ExecContext,
  repoPath: string,
  args: string,
  required = false,
): Promise<GitValueResult> {
  try {
    const result = await runDiscoveryCommand(ctx, `git -C ${shellQuote(repoPath)} ${args}`);
    if (result.code !== 0) {
      if (required) {
        const detail = firstLine(result.stderr) || firstLine(result.stdout);
        return {
          value: null,
          error: `${args} failed with exit code ${result.code}${detail === "" ? "" : `: ${detail}`}`,
        };
      }
      return { value: null, error: null };
    }
    const text = result.stdout.trim();
    return { value: text === "" ? null : text, error: null };
  } catch (error) {
    if (ctx.signal.aborted) {
      throw error;
    }
    return { value: null, error: errorText(error) };
  }
}

function normalizeBranch(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  return value === "HEAD" ? null : value;
}

async function readRepo(
  ctx: ExecContext,
  repoPath: string,
): Promise<{ repo: GitRepoInfo; errors: string[] }> {
  const errors: string[] = [];
  const collect = (result: GitValueResult): string | null => {
    if (result.error !== null) {
      errors.push(result.error);
    }
    return result.value;
  };

  const branch = normalizeBranch(
    collect(await gitValue(ctx, repoPath, "rev-parse --abbrev-ref HEAD", true)),
  );
  const remote = collect(await gitValue(ctx, repoPath, "config --get remote.origin.url"));
  const head = collect(await gitValue(ctx, repoPath, "rev-parse HEAD", true));
  const upstream = collect(
    await gitValue(ctx, repoPath, "rev-parse --abbrev-ref --symbolic-full-name '@{u}'"),
  );

  return { repo: { path: repoPath, branch, remote, head, upstream }, errors };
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
  let complete = true;

  for (const root of options.scanRoots) {
    try {
      const safe = assertSafeAbsolutePath(root, "git scan root");
      if (!roots.includes(safe)) {
        roots.push(safe);
      }
    } catch (error) {
      complete = false;
      warnings.push(`git scan root "${root}" ignored: ${errorText(error)}`);
    }
  }

  if (roots.length === 0) {
    if (options.scanRoots.length === 0) {
      warnings.push("git scan: no roots configured");
    }
    return { repos: [], warnings, complete: false };
  }

  const rawDepth = Number(options.scanMaxDepth);
  const depth =
    Number.isFinite(rawDepth) && rawDepth >= 1 ? Math.min(Math.floor(rawDepth), MAX_SCAN_DEPTH) : 1;

  const result = await runDiscoveryCommand(ctx, findCommand(roots, depth), FIND_MAX_BYTES);
  if (result.code !== 0) {
    if (ctx.signal.aborted) {
      throw new UpdaterError("COMMAND_FAILED", "git find aborted");
    }
    complete = false;
    const detail = firstLine(result.stderr);
    warnings.push(
      `git find failed with exit code ${result.code}${detail === "" ? "" : `: ${detail}`}`,
    );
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
      complete = false;
      warnings.push(`git repository "${marker}" ignored: ${errorText(error)}`);
    }
  }

  const repos: GitRepoInfo[] = [];
  for (const repoPath of [...repoPaths].sort()) {
    const { repo, errors } = await readRepo(ctx, repoPath);
    if (errors.length > 0) {
      warnings.push(`git ${repoPath}: metadata read failed: ${errors.join("; ")}`);
    }
    repos.push(repo);
  }

  return { repos, warnings, complete };
}
