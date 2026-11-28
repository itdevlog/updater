import { jsonError } from "@/lib/api/response";
import { getDb } from "@/lib/db";
import { getJob } from "@/lib/db/repositories/jobs";
import { getJobLogText } from "@/lib/db/repositories/logs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface JobLogDownloadRouteContext {
  params: Promise<{ id: string }>;
}

/** Downloads the stored log of one job as plain text. */
export async function GET(
  _request: Request,
  context: JobLogDownloadRouteContext,
): Promise<Response> {
  const { id } = await context.params;
  const db = getDb();
  const job = getJob(db, id);
  if (job === undefined) {
    return jsonError("NOT_FOUND", "Job not found", 404);
  }

  return new Response(getJobLogText(db, id), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="job-${id}.log"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
