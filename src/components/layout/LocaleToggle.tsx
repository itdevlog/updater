"use client";

import { Languages } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { buttonVariants } from "@/components/ui/button";
import { setLocaleAction } from "@/lib/i18n/actions";
import { useI18n } from "@/lib/i18n/client";
import { LOCALES, type Locale } from "@/lib/i18n/config";
import { cn } from "@/lib/utils";

const LOCALE_LABEL_KEYS: Record<Locale, string> = {
  ru: "locale.ru",
  en: "locale.en",
};

export function LocaleToggle() {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function selectLocale(next: string): void {
    if (next === locale) {
      return;
    }

    startTransition(async () => {
      await setLocaleAction(next as Locale);
      router.refresh();
    });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("locale.toggle")}
        className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "gap-1")}
        disabled={pending}
      >
        <Languages aria-hidden="true" />
        <span aria-hidden="true" className="text-xs font-medium uppercase">
          {locale}
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuLabel>{t("locale.label")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={locale} onValueChange={selectLocale}>
          {LOCALES.map((value) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {t(LOCALE_LABEL_KEYS[value])}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
