"use client";

import { Menu } from "lucide-react";
import { usePathname } from "next/navigation";

import { LocaleToggle } from "@/components/layout/LocaleToggle";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { buttonVariants } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

import { navItemForPath } from "./Sidebar";

export interface HeaderProps {
  onOpenMenu: () => void;
}

export function Header({ onOpenMenu }: HeaderProps) {
  const { t } = useI18n();
  const pathname = usePathname();
  const current = navItemForPath(pathname);

  return (
    <header className="bg-background/95 sticky top-0 z-30 flex h-14 items-center gap-3 border-b px-4 backdrop-blur md:px-6">
      <button
        aria-label={t("nav.openMenu")}
        className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "md:hidden")}
        onClick={onOpenMenu}
        type="button"
      >
        <Menu aria-hidden="true" />
      </button>

      <h1 className="flex-1 truncate text-sm font-medium">
        {t(current?.labelKey ?? "nav.overview")}
      </h1>

      <div className="flex items-center gap-1">
        <LocaleToggle />
        <ThemeToggle />
      </div>
    </header>
  );
}
