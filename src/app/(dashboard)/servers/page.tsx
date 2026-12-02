import { ServerTable } from "@/components/servers/ServerTable";
import { loadEnv } from "@/lib/config/env";
import { getDb } from "@/lib/db";
import { listServers } from "@/lib/db/repositories/servers";
import { getSettings } from "@/lib/db/repositories/settings";
import { t } from "@/lib/i18n/config";
import { getLocale } from "@/lib/i18n/server";
import { toServerDto } from "@/lib/servers/serialize";
import type { KeyFileDto } from "@/lib/servers/types";
import { listKeyFiles } from "@/lib/ssh/keys";

export const dynamic = "force-dynamic";

export default async function ServersPage() {
  const db = getDb();
  const locale = await getLocale(db);
  const servers = listServers(db).map(toServerDto);
  const settings = getSettings(db);

  let keys: KeyFileDto[] = [];
  try {
    keys = listKeyFiles(loadEnv().keysDir);
  } catch {
    // The add/edit form shows a localized "no keys" state.
  }

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t(locale, "servers.title")}</h1>
        <p className="text-muted-foreground text-sm">{t(locale, "servers.description")}</p>
      </div>
      <ServerTable initialServers={servers} keys={keys} scanNetworks={settings.scanNetworks} />
    </section>
  );
}
