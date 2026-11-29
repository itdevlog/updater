import { jsonOk, toErrorResponse } from "@/lib/api/response";
import { loadEnv } from "@/lib/config/env";
import { listKeyFiles } from "@/lib/ssh/keys";

export const runtime = "nodejs";

/**
 * Lists the SSH key files available in `KEYS_DIR`. Only metadata is returned;
 * private key contents never leave the server.
 */
export async function GET(_request?: Request): Promise<Response> {
  void _request;
  try {
    const env = loadEnv();

    return jsonOk({ keys: listKeyFiles(env.keysDir) });
  } catch (error) {
    return toErrorResponse(error);
  }
}
