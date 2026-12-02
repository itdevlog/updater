import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth/session";
import { loadEnv } from "@/lib/config/env";

export const dynamic = "force-dynamic";

export const POST = apiHandler({ mutation: true }, async () => {
  const env = loadEnv();
  const response = jsonOk({ ok: true });

  response.cookies.set(SESSION_COOKIE, "", {
    ...sessionCookieOptions(env.cookieSecure),
    maxAge: 0,
    expires: new Date(0),
  });

  return response;
});
