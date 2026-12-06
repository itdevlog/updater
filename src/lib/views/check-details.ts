export interface CheckDetailEntry {
  labelKey: string;
  value: string;
}

export interface CheckDetailCommit {
  hash: string;
  subject: string;
  date: string | null;
}

export interface CheckDetailImage {
  image: string;
  status: string | null;
  localDigest: string | null;
  remoteDigest: string | null;
  remoteKind: string | null;
}

export interface CheckDetailsSummary {
  entries: CheckDetailEntry[];
  commits: CheckDetailCommit[];
  images: CheckDetailImage[];
  warnings: string[];
  raw: string | null;
}

const LABEL_KEYS: Record<string, string> = {
  branch: "serviceDetail.checks.detail.branch",
  repoPath: "serviceDetail.checks.detail.repoPath",
  ahead: "serviceDetail.checks.detail.ahead",
  behind: "serviceDetail.checks.detail.behind",
  dirty: "serviceDetail.checks.detail.dirty",
  arch: "serviceDetail.checks.detail.arch",
  unit: "serviceDetail.checks.detail.unit",
  activeState: "serviceDetail.checks.detail.activeState",
  subState: "serviceDetail.checks.detail.subState",
  execMainStartTimestamp: "serviceDetail.checks.detail.execMainStartTimestamp",
  updateCommandPresent: "serviceDetail.checks.detail.updateCommandPresent",
  installedVersion: "serviceDetail.checks.detail.installedVersion",
  latestVersion: "serviceDetail.checks.detail.latestVersion",
  versionCommandPresent: "serviceDetail.checks.detail.versionCommandPresent",
  latestVersionCommandPresent: "serviceDetail.checks.detail.latestVersionCommandPresent",
  buildServices: "serviceDetail.checks.detail.buildServices",
  "git.branch": "serviceDetail.checks.detail.branch",
  "git.repoPath": "serviceDetail.checks.detail.repoPath",
  "git.ahead": "serviceDetail.checks.detail.ahead",
  "git.behind": "serviceDetail.checks.detail.behind",
  "git.dirty": "serviceDetail.checks.detail.dirty",
};

/**
 * Projects persisted check details into localized rows without inventing any
 * values. Unknown keys, commits and images are rendered from the stored JSON so
 * the operator can explain why a check reached its status.
 */
export function summarizeCheckDetails(value: string): CheckDetailsSummary {
  const parsed = parseRecord(value);
  if (parsed === null) {
    return { entries: [], commits: [], images: [], warnings: [], raw: null };
  }

  const entries: CheckDetailEntry[] = [];
  collectEntries(parsed, "", entries);

  return {
    entries,
    commits: collectCommits(parsed),
    images: collectImages(parsed),
    warnings: collectWarnings(parsed),
    raw: JSON.stringify(parsed, null, 2),
  };
}

function collectEntries(
  record: Record<string, unknown>,
  prefix: string,
  entries: CheckDetailEntry[],
): void {
  for (const [key, value] of Object.entries(record)) {
    if (key === "commits" || key === "images" || key === "warnings") {
      continue;
    }
    if (value === null || value === undefined) {
      continue;
    }

    const path = prefix.length === 0 ? key : `${prefix}.${key}`;
    if (isRecord(value)) {
      collectEntries(value, path, entries);
      continue;
    }

    const display = displayValue(value);
    if (display === null) {
      continue;
    }

    entries.push({
      labelKey: LABEL_KEYS[path] ?? path,
      value: display,
    });
  }
}

function collectCommits(record: Record<string, unknown>): CheckDetailCommit[] {
  const source = Array.isArray(record.commits)
    ? record.commits
    : isRecord(record.git) && Array.isArray(record.git.commits)
      ? record.git.commits
      : [];

  return source.flatMap((value) => {
    if (!isRecord(value) || typeof value.hash !== "string") {
      return [];
    }

    return [
      {
        hash: value.hash,
        subject: typeof value.subject === "string" ? value.subject : "",
        date: typeof value.date === "string" ? value.date : null,
      },
    ];
  });
}

function collectImages(record: Record<string, unknown>): CheckDetailImage[] {
  const source = Array.isArray(record.images) ? record.images : [];

  return source.flatMap((value) => {
    if (!isRecord(value) || typeof value.image !== "string") {
      return [];
    }

    return [
      {
        image: value.image,
        status: typeof value.status === "string" ? value.status : null,
        localDigest: typeof value.localDigest === "string" ? value.localDigest : null,
        remoteDigest: typeof value.remoteDigest === "string" ? value.remoteDigest : null,
        remoteKind: typeof value.remoteKind === "string" ? value.remoteKind : null,
      },
    ];
  });
}

function collectWarnings(record: Record<string, unknown>): string[] {
  if (!Array.isArray(record.warnings)) {
    return [];
  }

  return record.warnings.filter((value): value is string => typeof value === "string");
}

function parseRecord(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function displayValue(value: unknown): string | null {
  if (typeof value === "string") {
    return value.length === 0 ? null : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    const parts = value.filter(
      (entry): entry is string | number | boolean =>
        typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean",
    );

    return parts.length === 0 ? null : parts.join(", ");
  }

  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
