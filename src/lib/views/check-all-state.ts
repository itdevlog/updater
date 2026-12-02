export interface CheckAllFailedServer {
  serverName: string;
  code: string;
}

export interface CheckAllSummary {
  created: number;
  skipped: number;
  failed: number;
  failedServers: CheckAllFailedServer[];
}

/**
 * Normalizes the check-all API response for the overview. Failed servers keep
 * their names and error codes so the UI can show honest per-server results
 * instead of only aggregate counts.
 */
export function summarizeCheckAllResponse(value: unknown): CheckAllSummary {
  const record = isRecord(value) ? value : {};
  const jobs = Array.isArray(record.jobs) ? record.jobs : [];
  const failedServers = jobs.flatMap((job): CheckAllFailedServer[] => {
    if (!isRecord(job) || job.outcome !== "failed") {
      return [];
    }

    return [
      {
        serverName: stringValue(job.serverName) ?? stringValue(job.serverId) ?? "Unknown server",
        code: stringValue(job.code) ?? "INTERNAL",
      },
    ];
  });

  return {
    created: countOutcome(jobs, "created", record.created),
    skipped: countOutcome(jobs, "skipped", record.skipped),
    failed: countOutcome(jobs, "failed", record.failed),
    failedServers,
  };
}

function countOutcome(
  jobs: readonly unknown[],
  outcome: "created" | "skipped" | "failed",
  fallback: unknown,
): number {
  if (jobs.length > 0) {
    return jobs.filter((job) => isRecord(job) && job.outcome === outcome).length;
  }

  return typeof fallback === "number" && Number.isFinite(fallback) && fallback >= 0
    ? Math.floor(fallback)
    : 0;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
