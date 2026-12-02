import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { getJob } from "@/lib/db/repositories/jobs";
import { getMaxLogSeq, listJobLogsAfter } from "@/lib/db/repositories/logs";
import { UpdaterError } from "@/lib/errors";
import { toJobDetailDto } from "@/lib/jobs/serialize";
import { getServerRouteContext } from "@/lib/servers/api";
import { jobIdSchema } from "@/lib/validation/job";

const DETAIL_LOG_LIMIT = 1000;

export const GET = apiHandler({ params: jobIdSchema }, async ({ params }) => {
  const { db } = getServerRouteContext();
  const job = getJob(db, params.id);

  if (job === undefined) {
    throw new UpdaterError("NOT_FOUND", `Job ${params.id} not found`);
  }

  return jsonOk({
    job: toJobDetailDto(job),
    logs: {
      entries: listJobLogsAfter(db, job.id, 0, DETAIL_LOG_LIMIT).map((row) => ({
        seq: row.seq,
        stream: row.stream,
        chunk: row.chunk,
        createdAt: row.createdAt,
      })),
      maxSeq: getMaxLogSeq(db, job.id),
      logBytes: job.logBytes,
    },
  });
});
