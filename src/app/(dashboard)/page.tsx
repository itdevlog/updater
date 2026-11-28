import { PagePlaceholder } from "@/components/layout/PagePlaceholder";
import { getDb } from "@/lib/db";
import { getLocale, t } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const locale = await getLocale(getDb());

  return (
    <PagePlaceholder
      comingSoon={t(locale, "common.comingSoon")}
      description={t(locale, "overview.description")}
      emptyTitle={t(locale, "overview.empty")}
      title={t(locale, "overview.title")}
    />
  );
}
