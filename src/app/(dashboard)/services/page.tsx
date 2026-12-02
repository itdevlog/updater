import Link from "next/link";
import { ServiceTable } from "@/components/services/ServiceTable";
import { getDb } from "@/lib/db";
import { listServers } from "@/lib/db/repositories/servers";
import { getSettings } from "@/lib/db/repositories/settings";
import { t } from "@/lib/i18n/config";
import { getLocale } from "@/lib/i18n/server";
import {
  getServicesPageData,
  isServicesFilterActive,
  parseServicesPageQuery,
} from "@/lib/views/services";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

export default async function ServicesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const db = getDb();
  const locale = await getLocale(db);
  const settings = getSettings(db);
  const query = parseServicesPageQuery(normalize(await searchParams));
  const data = await getServicesPageData(db, query);
  const servers = listServers(db);
  const serverOptions = servers.map((server) => ({ id: server.id, name: server.name }));
  const tags = [...new Set(servers.flatMap((server) => parseTags(server.tags)))].sort((a, b) =>
    a.localeCompare(b),
  );

  return (
    <section className="space-y-4">
      <nav aria-label={t(locale, "services.breadcrumb")} className="text-sm">
        <ol className="text-muted-foreground flex flex-wrap items-center gap-2">
          <li>
            <Link className="underline-offset-4 hover:underline" href="/servers">
              {t(locale, "nav.servers")}
            </Link>
          </li>
          <li aria-hidden="true">→</li>
          <li aria-current="page" className="text-foreground font-medium">
            {t(locale, "nav.services")}
          </li>
        </ol>
      </nav>

      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t(locale, "services.title")}</h1>
        <p className="text-muted-foreground text-sm">{t(locale, "services.description")}</p>
      </div>

      <ServiceTable
        key={`${query.serverId ?? ""}:${query.tag ?? ""}:${query.type}:${query.state}:${query.updateStatus}:${query.search ?? ""}:${query.sort}:${query.order}:${query.page}:${query.pageSize}`}
        filterActive={isServicesFilterActive(query)}
        global={{
          query,
          resetHref: "/services",
          serverOptions,
          tags,
        }}
        page={query.page}
        pageSize={query.pageSize}
        query={query}
        registryTotal={data.registryTotal}
        rows={data.rows}
        timezone={settings.timezone}
        total={data.total}
      />
    </section>
  );
}

function normalize(params: SearchParams): Record<string, string> {
  const result: Record<string, string> = {};

  for (const [key, value] of Object.entries(params)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined && first.length > 0) {
      result[key] = first;
    }
  }

  return result;
}

function parseTags(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);

    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}
