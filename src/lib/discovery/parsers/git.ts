import { UpdaterError } from "@/lib/errors";

import type { GitCommitInfo, GitStatusInfo } from "../types";

interface StatusHeader {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
}

function parseHeader(header: string): StatusHeader {
  let text = header;
  let ahead = 0;
  let behind = 0;

  const bracket = text.indexOf("[");
  if (bracket >= 0) {
    const end = text.indexOf("]", bracket);
    const counts = end >= 0 ? text.slice(bracket + 1, end) : text.slice(bracket + 1);
    const aheadMatch = /ahead\s+(\d+)/.exec(counts);
    const behindMatch = /behind\s+(\d+)/.exec(counts);
    ahead = aheadMatch === null ? 0 : Number(aheadMatch[1]);
    behind = behindMatch === null ? 0 : Number(behindMatch[1]);
    text = text.slice(0, bracket).trim();
  }

  if (text === "" || text === "HEAD (no branch)" || text.startsWith("HEAD detached")) {
    return { branch: null, upstream: null, ahead, behind };
  }

  const noCommits = /^(?:No commits yet on|Initial commit on)\s+(.+)$/.exec(text);
  if (noCommits !== null) {
    const branch = noCommits[1]?.trim() ?? "";
    return { branch: branch === "" ? null : branch, upstream: null, ahead, behind };
  }

  const tracking = text.indexOf("...");
  if (tracking >= 0) {
    const branch = text.slice(0, tracking).trim();
    const upstream = text.slice(tracking + 3).trim();
    return {
      branch: branch === "" ? null : branch,
      upstream: upstream === "" ? null : upstream,
      ahead,
      behind,
    };
  }

  return { branch: text, upstream: null, ahead, behind };
}

/**
 * Parses `git status --porcelain=v1 --branch`. Header lines describe branch
 * tracking; every other non-empty line marks the tree dirty.
 */
export function parseGitStatus(text: string): GitStatusInfo {
  let header: StatusHeader = { branch: null, upstream: null, ahead: 0, behind: 0 };
  const entries: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, "");
    if (line.startsWith("## ")) {
      header = parseHeader(line.slice(3).trim());
    } else if (line.trim() !== "") {
      entries.push(line);
    }
  }

  return {
    ...header,
    dirty: entries.length > 0,
    entries,
  };
}

/**
 * Parses `git rev-list --left-right --count HEAD...@{u}` (`ahead\tbehind`).
 * Whitespace variants are accepted; anything else is rejected.
 */
export function parseGitRevList(text: string): { ahead: number; behind: number } {
  const parts = text.trim().split(/\s+/);
  if (parts.length !== 2 || !parts.every((part) => /^\d+$/.test(part))) {
    throw new UpdaterError(
      "INTERNAL",
      `unexpected git rev-list output: ${JSON.stringify(text.trim())}`,
    );
  }

  const ahead = Number(parts[0]);
  const behind = Number(parts[1]);
  if (!Number.isSafeInteger(ahead) || !Number.isSafeInteger(behind)) {
    throw new UpdaterError("INTERNAL", "git rev-list counts are not safe integers");
  }

  return { ahead, behind };
}

/**
 * Parses `git log --format='%h%x09%s'` rows. A tab separator is preferred,
 * but the first whitespace run is accepted for other formats.
 */
export function parseGitLog(text: string): GitCommitInfo[] {
  const commits: GitCommitInfo[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") {
      continue;
    }

    const match = /^(\S+)(?:\s+(.*))?$/.exec(line);
    if (match === null) {
      continue;
    }

    const hash = match[1] ?? "";
    const subject = match[2]?.trim() ?? "";
    if (hash !== "") {
      commits.push({ hash, subject });
    }
  }

  return commits;
}
