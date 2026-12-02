import { SettingsForm } from "@/components/settings/SettingsForm";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/db/repositories/settings";
import { t } from "@/lib/i18n/config";
import { getLocale } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const db = getDb();
  const locale = await getLocale(db);
  const settings = getSettings(db);

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t(locale, "settings.title")}</h1>
        <p className="text-muted-foreground text-sm">{t(locale, "settings.description")}</p>
      </div>
      <SettingsForm initialSettings={settings} />
    </section>
  );
}
