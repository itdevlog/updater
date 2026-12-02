import { buildAptPlan, previewApt } from "@/lib/apt";
import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { getServer } from "@/lib/db/repositories/servers";
import { hashCommandPlan } from "@/lib/domain/command-plan";
import { UpdaterError } from "@/lib/errors";
import { getServerRouteContext } from "@/lib/servers/api";
import { serverIdSchema } from "@/lib/validation/server";

export const GET = apiHandler({ params: serverIdSchema }, async ({ params }) => {
  const { db } = getServerRouteContext();
  const server = getServer(db, params.id);

  if (server === undefined) {
    throw new UpdaterError("NOT_FOUND", `Server ${params.id} not found`);
  }

  const commandPlan = buildAptPlan({ isRoot: false });

  return jsonOk({
    preview: previewApt({ isRoot: false }),
    commandPlan,
    commandPlanHash: hashCommandPlan(commandPlan),
  });
});
