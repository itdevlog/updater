import { PagePlaceholder } from "@/components/layout/PagePlaceholder";
import { getDb } from "@/lib/db";
import { getLocale, t } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

export default async function ServersPage() {
  const locale = await getLocale(getDb());

  return (
    <PagePlaceholder
      comingSoon={t(locale, "common.comingSoon")}
      description={t(locale, "servers.description")}
      emptyTitle={t(locale, "servers.empty")}
      title={t(locale, "servers.title")}
    />
  );
}
