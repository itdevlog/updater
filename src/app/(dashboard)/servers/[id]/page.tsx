import Link from "next/link";
import { notFound } from "next/navigation";

import { PackageTable } from "@/components/packages/PackageTable";
import { ServerHeader } from "@/components/servers/ServerHeader";
import { ServerHistory } from "@/components/servers/ServerHistory";
import { ServerSettings } from "@/components/servers/ServerSettings";
import { FoundTable } from "@/components/services/FoundTable";
import { ServiceTable } from "@/components/services/ServiceTable";
import { getDb } from "@/lib/db";
import { getLocale, t } from "@/lib/i18n/server";
import { cn } from "@/lib/utils";
import { getServerDetail } from "@/lib/views/server-detail";

export const dynamic = "force-dynamic";

const TAB_KEYS = ["services", "packages", "found", "history", "settings"] as const;
type TabKey = (typeof TAB_KEYS)[number];

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function readTab(value: string | string[] | undefined): TabKey {
  const raw = first(value);
  return raw !== undefined && (TAB_KEYS as readonly string[]).includes(raw)
    ? (raw as TabKey)
    : "services";
}

function tabHref(serverId: string, tab: TabKey): string {
  return tab === "services"
    ? `/servers/${encodeURIComponent(serverId)}`
    : `/servers/${encodeURIComponent(serverId)}?tab=${tab}`;
}

export default async function ServerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const db = getDb();
  const locale = await getLocale(db);
  const detail = await getServerDetail(db, id);

  if (detail === null) {
    notFound();
  }

  const activeTab = readTab(query.tab);
  const tabs: Array<{ key: TabKey; label: string }> = [
    { key: "services", label: t(locale, "servers.detail.tabs.services") },
    { key: "packages", label: t(locale, "servers.detail.tabs.packages") },
    { key: "found", label: t(locale, "servers.detail.tabs.found") },
    { key: "history", label: t(locale, "servers.detail.tabs.history") },
    { key: "settings", label: t(locale, "servers.detail.tabs.settings") },
  ];

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <ServerHeader server={detail.server} />

      <div className="space-y-4">
        <nav
          aria-label={t(locale, "servers.detail.tabs.label")}
          className="flex gap-1 overflow-x-auto border-b"
        >
          {tabs.map((tab) => {
            const active = tab.key === activeTab;

            return (
              <Link
                key={tab.key}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors",
                  active
                    ? "border-primary text-foreground"
                    : "text-muted-foreground hover:text-foreground border-transparent",
                )}
                href={tabHref(detail.server.id, tab.key)}
              >
                {tab.label}
              </Link>
            );
          })}
        </nav>

        {activeTab === "services" ? (
          <ServiceTable locale={locale} services={detail.services} />
        ) : null}

        {activeTab === "packages" ? (
          <PackageTable
            checkedAt={detail.server.packagesCheckedAt}
            packages={detail.packages}
            rebootRequired={detail.server.rebootRequired}
            serverId={detail.server.id}
          />
        ) : null}

        {activeTab === "found" ? <FoundTable locale={locale} services={detail.found} /> : null}

        {activeTab === "history" ? (
          <ServerHistory jobs={detail.jobs} locale={locale} serverId={detail.server.id} />
        ) : null}

        {activeTab === "settings" ? <ServerSettings server={detail.server} /> : null}
      </div>
    </div>
  );
}
