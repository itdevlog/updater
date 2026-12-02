import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { getServerRouteContext } from "@/lib/servers/api";
import { MAX_KEY_REQUEST_BYTES } from "@/lib/keys/limits";
import { listKeys, uploadKey } from "@/lib/ssh/key-store";
import { keyUploadSchema } from "@/lib/validation/key";

export const GET = apiHandler({}, async () => {
  const { db, keysDir } = getServerRouteContext();

  return jsonOk({ keys: listKeys(db, keysDir) });
});

export const POST = apiHandler(
  {
    body: keyUploadSchema,
    maxBodyBytes: MAX_KEY_REQUEST_BYTES,
    rateLimit: mutationRateLimiter,
  },
  async ({ body }) => {
    const { db, keysDir, keyEncryptionSecret } = getServerRouteContext();
    const key = uploadKey(db, keysDir, keyEncryptionSecret, body);

    return jsonOk({ key }, 201);
  },
);
