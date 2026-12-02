import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { getServerRouteContext } from "@/lib/servers/api";
import { deleteKey } from "@/lib/ssh/key-store";
import { keyNameSchema } from "@/lib/validation/key";

export const DELETE = apiHandler(
  { params: keyNameSchema, rateLimit: mutationRateLimiter },
  async ({ params }) => {
    const { db, keysDir } = getServerRouteContext();
    await deleteKey(db, keysDir, params.name);

    return jsonOk({ ok: true });
  },
);
