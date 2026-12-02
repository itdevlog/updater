import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { getSettings } from "@/lib/db/repositories/settings";
import { UpdaterError } from "@/lib/errors";
import { scanNetwork } from "@/lib/network/scan";
import { scanGate } from "@/lib/network/scan-policy";
import { getServerRouteContext } from "@/lib/servers/api";
import { networkScanBodySchema } from "@/lib/validation/scan";

export const POST = apiHandler(
  { body: networkScanBodySchema, rateLimit: mutationRateLimiter },
  async ({ request, body }) => {
    const { db } = getServerRouteContext();
    const settings = getSettings(db);
    const configured = settings.scanNetworks.find(
      (network) => network.cidr === body.cidr && network.port === body.port,
    );

    if (configured === undefined) {
      throw new UpdaterError("VALIDATION_ERROR", "Scan target is not configured");
    }

    if (!scanGate.tryStart()) {
      throw new UpdaterError("RATE_LIMITED", "A network scan is already running or cooling down");
    }

    try {
      const result = await scanNetwork(configured, { signal: request.signal });

      return jsonOk({
        cidr: configured.cidr,
        port: configured.port,
        hosts: result.hosts,
        scanned: result.scanned,
        durationMs: result.durationMs,
      });
    } finally {
      scanGate.finish();
    }
  },
);
