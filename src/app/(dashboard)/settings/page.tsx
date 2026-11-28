import { PagePlaceholder } from "@/components/layout/PagePlaceholder";
import { getDb } from "@/lib/db";
import { getLocale, t } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const locale = await getLocale(getDb());

  return (
    <PagePlaceholder
      comingSoon={t(locale, "common.comingSoon")}
      description={t(locale, "settings.description")}
      emptyTitle={t(locale, "settings.empty")}
      title={t(locale, "settings.title")}
    />
  );
}
