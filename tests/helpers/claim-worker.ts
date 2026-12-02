import { createDb } from "@/lib/db";
import {
  cancelQueuedJob,
  claimNextJob,
  finishJob,
  getJob,
  requestRunningCancellation,
} from "@/lib/jobs/queue";

interface GoMessage {
  type: "go";
  startAt: number;
}

const filename = process.argv[2];
const operation = process.argv[3] ?? "claim";
const jobId = process.argv[4] === "" ? undefined : process.argv[4];

if (filename === undefined) {
  throw new Error("claim-worker requires a database filename");
}

const db = createDb(filename);

process.send?.({ type: "ready" });

process.on("message", (message: unknown) => {
  if (!isGoMessage(message)) return;

  setTimeout(
    () => {
      try {
        const result = executeOperation();
        process.send?.(result, () => {
          db.$client.close();
          process.disconnect();
        });
      } catch (error) {
        process.send?.(
          {
            type: "error",
            message: error instanceof Error ? (error.stack ?? error.message) : String(error),
          },
          () => {
            db.$client.close();
            process.disconnect();
          },
        );
      }
    },
    Math.max(0, message.startAt - Date.now()),
  );
});

function executeOperation(): Record<string, unknown> {
  const now = Date.now();

  switch (operation) {
    case "claim": {
      const job = claimNextJob(db, { activeServers: new Set(), now });
      return {
        type: "result",
        operation,
        changed: job !== null,
        jobId: job?.id ?? null,
        serverId: job?.serverId ?? null,
        status: job?.status ?? null,
        cancelRequestedAt: null,
      };
    }
    case "cancel": {
      const changed = cancelQueuedJob(db, requireJobId(), now);
      const row = getJob(db, requireJobId());
      return {
        type: "result",
        operation,
        changed,
        jobId: row?.id ?? null,
        serverId: row?.serverId ?? null,
        status: row?.status ?? null,
        cancelRequestedAt: row?.cancelRequestedAt ?? null,
      };
    }
    case "request-cancel": {
      const changed = requestRunningCancellation(db, requireJobId(), now);
      const row = getJob(db, requireJobId());
      return {
        type: "result",
        operation,
        changed,
        jobId: row?.id ?? null,
        serverId: row?.serverId ?? null,
        status: row?.status ?? null,
        cancelRequestedAt: row?.cancelRequestedAt ?? null,
      };
    }
    case "finish-succeeded": {
      const changed = finishJob(db, requireJobId(), { status: "succeeded", finishedAt: now });
      const row = getJob(db, requireJobId());
      return {
        type: "result",
        operation,
        changed,
        jobId: row?.id ?? null,
        serverId: row?.serverId ?? null,
        status: row?.status ?? null,
        cancelRequestedAt: row?.cancelRequestedAt ?? null,
      };
    }
    default:
      throw new Error(`Unknown worker operation "${operation}"`);
  }
}

function requireJobId(): string {
  if (jobId === undefined) {
    throw new Error(`${operation} requires a job id`);
  }
  return jobId;
}

function isGoMessage(value: unknown): value is GoMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "go" &&
    typeof (value as { startAt?: unknown }).startAt === "number"
  );
}
