import { apiHandler } from "@/lib/api/handler";
import { getJob } from "@/lib/db/repositories/jobs";
import { UpdaterError } from "@/lib/errors";
import { createJobLogStream, getJobLogBus } from "@/lib/jobs/sse";
import { getServerRouteContext } from "@/lib/servers/api";
import { jobIdSchema } from "@/lib/validation/job";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = apiHandler({ params: jobIdSchema }, async ({ request, params }) => {
  const { db } = getServerRouteContext();
  const job = getJob(db, params.id);

  if (job === undefined) {
    throw new UpdaterError("NOT_FOUND", `Job ${params.id} not found`);
  }

  const { stream } = createJobLogStream({
    db,
    bus: getJobLogBus(),
    jobId: job.id,
    afterSeq: parseLastEventId(request),
    signal: request.signal,
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
});

/**
 * `Last-Event-ID` is authoritative for reconnects. The `after` query is used
 * for the first connection when the page starts from a bounded tail.
 */
function parseLastEventId(request: Request): number {
  const header = request.headers.get("last-event-id");
  const query = new URL(request.url).searchParams.get("after");
  const raw = header !== null && header.trim().length > 0 ? header : query;

  if (raw === null || raw.trim().length === 0) {
    return 0;
  }

  const value = raw.trim();
  if (!/^\d+$/.test(value)) {
    throw new UpdaterError("VALIDATION_ERROR", "Last-Event-ID must be a non-negative integer");
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new UpdaterError("VALIDATION_ERROR", "Last-Event-ID is out of range");
  }

  return parsed;
}
