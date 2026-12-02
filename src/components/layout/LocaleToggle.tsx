"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { setLocaleAction } from "@/lib/i18n/actions";
import { useI18n } from "@/lib/i18n/client";
import { LOCALES, type Locale } from "@/lib/i18n/config";

export function LocaleToggle() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function changeLocale(nextLocale: Locale) {
    if (nextLocale === locale || pending) {
      return;
    }

    startTransition(async () => {
      await setLocaleAction(nextLocale);
      router.refresh();
    });
  }

  return (
    <div
      aria-label={t("locale.label")}
      className="flex items-center gap-0.5 rounded-lg border p-0.5"
      role="group"
    >
      {LOCALES.map((item) => (
        <Button
          aria-label={t(`locale.${item}`)}
          aria-pressed={item === locale}
          className="min-w-9 px-2"
          disabled={pending}
          key={item}
          onClick={() => changeLocale(item)}
          size="xs"
          type="button"
          variant={item === locale ? "secondary" : "ghost"}
        >
          {item.toUpperCase()}
        </Button>
      ))}
    </div>
  );
}
