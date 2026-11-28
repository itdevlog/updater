import { ServerTable } from "@/components/servers/ServerTable";
import { getDb } from "@/lib/db";
import { listServers } from "@/lib/db/repositories/servers";
import { getLocale, t } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

export default async function ServersPage() {
  const db = getDb();
  const locale = await getLocale(db);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t(locale, "servers.title")}
        </h1>
        <p className="text-muted-foreground text-sm">{t(locale, "servers.description")}</p>
      </div>

      <ServerTable initialServers={listServers(db)} />
    </div>
  );
}
