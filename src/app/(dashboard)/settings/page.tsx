import { SettingsForm } from "@/components/settings/SettingsForm";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/db/repositories/settings";
import { getLocale, t } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const db = getDb();
  const locale = await getLocale(db);

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t(locale, "settings.title")}
        </h1>
        <p className="text-muted-foreground text-sm">{t(locale, "settings.description")}</p>
      </div>

      <SettingsForm initialSettings={getSettings(db)} />
    </div>
  );
}
