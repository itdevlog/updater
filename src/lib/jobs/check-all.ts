import type { Database } from "@/lib/db/client";
import { enqueueJob } from "@/lib/db/repositories/jobs";
import { listServers } from "@/lib/db/repositories/servers";
import type { EnqueueResult } from "@/lib/jobs/types";
import type { CreateJobInput } from "@/lib/domain/job";
import { UpdaterError, type ErrorCode } from "@/lib/errors";
import { toJobDto, type JobDto } from "@/lib/jobs/serialize";

export type CheckAllOutcome = "created" | "skipped" | "failed";

export interface CheckAllJob {
  serverId: string;
  serverName: string;
  outcome: CheckAllOutcome;
  jobId?: string;
  job?: JobDto;
  code?: ErrorCode;
}

export interface CheckAllResponse {
  jobs: CheckAllJob[];
  created: number;
  skipped: number;
  failed: number;
}

export type CheckAllEnqueue = (db: Database, input: CreateJobInput) => EnqueueResult;

/**
 * Queues one read-only server-wide check per server through the central enqueue
 * path. The enqueue dependency is injectable for deterministic failure tests;
 * production always uses the real transactional dedup implementation. A
 * per-server failure is reported honestly and never rejects the other servers.
 */
export function runCheckAll(db: Database, enqueue: CheckAllEnqueue = enqueueJob): CheckAllResponse {
  const jobs = listServers(db).map((server): CheckAllJob => {
    try {
      const result = enqueue(db, { kind: "check", serverId: server.id });

      return {
        serverId: server.id,
        serverName: server.name,
        outcome: result.outcome === "created" ? "created" : "skipped",
        jobId: result.job.id,
        job: toJobDto(result.job),
      };
    } catch (error) {
      return {
        serverId: server.id,
        serverName: server.name,
        outcome: "failed",
        code: error instanceof UpdaterError ? error.code : "INTERNAL",
      };
    }
  });

  return {
    jobs,
    created: jobs.filter((job) => job.outcome === "created").length,
    skipped: jobs.filter((job) => job.outcome === "skipped").length,
    failed: jobs.filter((job) => job.outcome === "failed").length,
  };
}
