"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n/client";
import { LocaleToggle } from "./LocaleToggle";
import { NAVIGATION, isNavigationItemActive } from "./navigation";
import { ThemeToggle } from "./ThemeToggle";

export function Header() {
  const { t } = useI18n();
  const pathname = usePathname();
  const router = useRouter();

  async function logout() {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.push("/login");
      router.refresh();
    }
  }

  return (
    <header className="bg-background/95 supports-[backdrop-filter]:bg-background/80 sticky top-0 z-30 border-b backdrop-blur">
      <div className="flex h-16 items-center gap-3 px-4 sm:px-6 lg:px-8">
        <Link
          className="focus-visible:ring-ring rounded-md text-lg font-semibold tracking-tight outline-none focus-visible:ring-2 lg:hidden"
          href="/"
        >
          {t("app.name")}
        </Link>

        <div className="ml-auto flex items-center gap-1">
          <LocaleToggle />
          <ThemeToggle />
          <Button onClick={logout} size="sm" type="button" variant="ghost">
            <LogOut aria-hidden="true" />
            <span className="hidden sm:inline">{t("auth.logout")}</span>
            <span className="sr-only sm:hidden">{t("auth.logout")}</span>
          </Button>
        </div>
      </div>

      <nav aria-label={t("nav.mobile")} className="border-t lg:hidden">
        <ul className="flex gap-1 overflow-x-auto px-2 py-2">
          {NAVIGATION.map((item) => {
            const active = isNavigationItemActive(pathname, item.href, item.exact);
            const Icon = item.icon;

            return (
              <li key={item.href} className="shrink-0">
                <Link
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "focus-visible:ring-ring flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors outline-none focus-visible:ring-2",
                    active
                      ? "bg-accent text-accent-foreground"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-accent-foreground",
                  )}
                  href={item.href}
                >
                  <Icon aria-hidden="true" className="size-4" />
                  <span>{t(item.key)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </header>
  );
}
