import { PagePlaceholder } from "@/components/layout/PagePlaceholder";
import { getDb } from "@/lib/db";
import { getLocale, t } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

export default async function JobsPage() {
  const locale = await getLocale(getDb());

  return (
    <PagePlaceholder
      comingSoon={t(locale, "common.comingSoon")}
      description={t(locale, "jobs.description")}
      emptyTitle={t(locale, "jobs.empty")}
      title={t(locale, "jobs.title")}
    />
  );
}
