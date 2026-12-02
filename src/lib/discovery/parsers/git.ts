import type { GitAheadBehind, GitCommitInfo, GitStatusInfo } from "@/lib/discovery/types";

const NO_COMMITS_PREFIX = "No commits yet on ";

export function parseGitStatus(text: string): GitStatusInfo {
  let branch: string | null = null;
  let dirty = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line.length === 0) {
      continue;
    }

    if (line.startsWith("## ")) {
      branch = parseBranch(line.slice(3).trim());
      continue;
    }

    dirty = true;
  }

  return { branch, dirty };
}

export function parseGitRevList(text: string): GitAheadBehind {
  const values = text
    .trim()
    .split(/\s+/)
    .map((value) => Number.parseInt(value, 10))
    .filter((value) => Number.isInteger(value) && value >= 0);

  if (values.length < 2) {
    return { ahead: 0, behind: 0 };
  }

  return { ahead: values[0], behind: values[1] };
}

export function parseGitLog(text: string): GitCommitInfo | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const [firstLine, ...remainingLines] = trimmed.split(/\r?\n/);
  if (firstLine === undefined) {
    return null;
  }

  if (firstLine.includes("\t")) {
    const [hash, subject, date] = firstLine.split("\t");
    const trimmedHash = hash?.trim() ?? "";
    if (trimmedHash.length === 0) {
      return null;
    }

    return {
      hash: trimmedHash,
      subject: subject?.trim() ?? "",
      date: date?.trim() || null,
    };
  }

  const hash = firstLine.trim();
  if (hash.length === 0) {
    return null;
  }

  return {
    hash,
    subject: remainingLines[0]?.trim() ?? "",
    date: remainingLines[1]?.trim() || null,
  };
}

function parseBranch(header: string): string | null {
  const branchInfo = header.startsWith(NO_COMMITS_PREFIX)
    ? header.slice(NO_COMMITS_PREFIX.length).trim()
    : header;

  const branch = (branchInfo.split("...")[0] ?? "").split(/\s+/)[0] ?? "";
  if (branch.length === 0 || branch === "HEAD") {
    return null;
  }

  return branch;
}
