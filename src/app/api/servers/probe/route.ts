import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { probeRateLimiter } from "@/lib/auth/rate-limit";
import { probeServer } from "@/lib/ssh/connection";
import { serverProbeSchema } from "@/lib/validation/server";

export const POST = apiHandler(
  {
    body: serverProbeSchema,
    rateLimit: {
      limiter: probeRateLimiter,
      key: ({ ip }) => ip,
    },
  },
  async ({ body }) => {
    const { fingerprint } = await probeServer(body);

    return jsonOk({ fingerprint });
  },
);
