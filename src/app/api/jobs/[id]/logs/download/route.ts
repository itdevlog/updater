import { apiHandler } from "@/lib/api/handler";
import { getJob } from "@/lib/db/repositories/jobs";
import { getJobLogText } from "@/lib/db/repositories/logs";
import { ansiToPlainText } from "@/lib/jobs/ansi";
import { UpdaterError } from "@/lib/errors";
import { getServerRouteContext } from "@/lib/servers/api";
import { jobIdSchema } from "@/lib/validation/job";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = apiHandler({ params: jobIdSchema }, async ({ params }) => {
  const { db } = getServerRouteContext();
  const job = getJob(db, params.id);

  if (job === undefined) {
    throw new UpdaterError("NOT_FOUND", `Job ${params.id} not found`);
  }

  // Downloads are intentionally plain text: terminal control codes are removed
  // so the file opens cleanly in editors and cannot carry hidden escapes.
  return new Response(ansiToPlainText(getJobLogText(db, job.id)), {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeFilename(job.id)}.log"`,
      "Cache-Control": "no-store",
    },
  });
});

function safeFilename(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128);

  return safe.length > 0 ? `job-${safe}` : "job";
}
