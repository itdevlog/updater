import { buildAptPlan } from "@/lib/apt";
import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { enqueueJob } from "@/lib/db/repositories/jobs";
import { getServer } from "@/lib/db/repositories/servers";
import { hashCommandPlan } from "@/lib/domain/command-plan";
import { UpdaterError } from "@/lib/errors";
import { toJobDto } from "@/lib/jobs/serialize";
import { getServerRouteContext } from "@/lib/servers/api";
import { aptApplySchema } from "@/lib/validation/apt";
import { serverIdSchema } from "@/lib/validation/server";

export const POST = apiHandler(
  {
    params: serverIdSchema,
    body: aptApplySchema,
    rateLimit: mutationRateLimiter,
  },
  async ({ params, body }) => {
    const { db } = getServerRouteContext();
    const server = getServer(db, params.id);

    if (server === undefined) {
      throw new UpdaterError("NOT_FOUND", `Server ${params.id} not found`);
    }

    const commandPlan = buildAptPlan({ isRoot: false });
    const commandPlanHash = hashCommandPlan(commandPlan);

    if (commandPlanHash !== body.commandPlanHash) {
      throw new UpdaterError(
        "PREVIEW_STALE",
        "The APT command plan changed since the preview; request a new preview",
      );
    }

    const result = enqueueJob(db, {
      kind: "apt_apply",
      serverId: server.id,
      payload: { commandPlan, commandPlanHash },
    });

    return jsonOk({ outcome: result.outcome, job: toJobDto(result.job) });
  },
);
