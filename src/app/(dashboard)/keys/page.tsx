import { KeyManager } from "@/components/keys/KeyManager";
import { loadEnv } from "@/lib/config/env";
import { getDb } from "@/lib/db";
import { t } from "@/lib/i18n/config";
import { getLocale } from "@/lib/i18n/server";
import type { KeyMetadataDto } from "@/lib/keys/types";
import { listKeys } from "@/lib/ssh/key-store";

export const dynamic = "force-dynamic";

export default async function KeysPage() {
  const db = getDb();
  const locale = await getLocale(db);
  let initialKeys: KeyMetadataDto[] = [];
  let initialLoadError = false;

  try {
    initialKeys = listKeys(db, loadEnv().keysDir);
  } catch {
    initialLoadError = true;
  }

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t(locale, "keys.title")}</h1>
        <p className="text-muted-foreground text-sm">{t(locale, "keys.description")}</p>
      </div>
      <KeyManager initialKeys={initialKeys} initialLoadError={initialLoadError} />
    </section>
  );
}
