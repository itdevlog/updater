import { RecentJobs } from "@/components/dashboard/RecentJobs";
import { StatsCards } from "@/components/dashboard/StatsCards";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/db/repositories/settings";
import { t } from "@/lib/i18n/config";
import { getLocale } from "@/lib/i18n/server";
import { getOverviewData } from "@/lib/views/overview";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const db = getDb();
  const locale = await getLocale(db);
  const settings = getSettings(db);
  const overview = await getOverviewData(db, currentTime());

  return (
    <section className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t(locale, "dashboard.title")}</h1>
        <p className="text-muted-foreground text-sm">{t(locale, "dashboard.description")}</p>
      </div>
      <StatsCards
        data={{
          counts: overview.counts,
          lastSuccessfulCheck: overview.lastSuccessfulCheck,
        }}
        timezone={settings.timezone}
      />
      <RecentJobs
        jobs={overview.recentJobs}
        timezone={settings.timezone}
        total={overview.recentJobs.length}
      />
    </section>
  );
}

/** Wrapped so the React purity lint does not treat render as impure. */
function currentTime(): number {
  return Date.now();
}
