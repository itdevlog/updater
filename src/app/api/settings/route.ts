import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { getSettings, updateSettings } from "@/lib/db/repositories/settings";
import { setLocaleCookie } from "@/lib/i18n/locale-cookie";
import { getServerRouteContext } from "@/lib/servers/api";
import { settingsPatchSchema } from "@/lib/validation/settings";

export const GET = apiHandler({}, async () => {
  const { db } = getServerRouteContext();

  return jsonOk(getSettings(db));
});

/**
 * Partial settings updates are applied and returned in the same response, so
 * the settings form can display the new values without a page restart. A
 * locale change also updates the precedence cookie used by `getLocale`.
 */
export const PATCH = apiHandler({ body: settingsPatchSchema }, async ({ body }) => {
  const { db } = getServerRouteContext();
  const next = updateSettings(db, body);

  if (body.locale !== undefined) {
    await setLocaleCookie(body.locale);
  }

  return jsonOk(next);
});
