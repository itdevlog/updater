import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { checkAllRateLimiter } from "@/lib/auth/rate-limit";
import { runCheckAll } from "@/lib/jobs/check-all";
import { getServerRouteContext } from "@/lib/servers/api";

/**
 * Queues one read-only server-wide check per server through the central
 * enqueue/dedup path. Apply jobs are never created automatically.
 */
export const POST = apiHandler({ rateLimit: checkAllRateLimiter }, async (): Promise<Response> => {
  const { db } = getServerRouteContext();

  return jsonOk(runCheckAll(db));
});
