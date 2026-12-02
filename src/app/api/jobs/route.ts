import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { listJobs } from "@/lib/db/repositories/jobs";
import { toJobDto } from "@/lib/jobs/serialize";
import { getServerRouteContext } from "@/lib/servers/api";
import { jobListQuerySchema, type JobListQuery } from "@/lib/validation/job";

export const GET = apiHandler({ query: jobListQuerySchema }, async ({ query }) => {
  const { db } = getServerRouteContext();
  const page = listJobs(db, filterOf(query), {
    page: query.page,
    pageSize: query.pageSize as 50 | 100,
  });

  return jsonOk({
    jobs: page.rows.map(toJobDto),
    total: page.total,
    page: query.page,
    pageSize: query.pageSize,
  });
});

function filterOf(query: JobListQuery) {
  return {
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(query.kind === undefined ? {} : { kind: query.kind }),
    ...(query.serverId === undefined ? {} : { serverId: query.serverId }),
    ...(query.batchId === undefined ? {} : { batchId: query.batchId }),
  };
}
