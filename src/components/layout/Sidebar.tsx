"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n/client";
import { NAVIGATION, isNavigationItemActive } from "./navigation";

export function Sidebar() {
  const { t } = useI18n();
  const pathname = usePathname();

  return (
    <aside className="bg-sidebar text-sidebar-foreground sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r lg:flex">
      <div className="flex h-16 items-center border-b px-6">
        <Link
          className="focus-visible:ring-sidebar-ring rounded-md text-lg font-semibold tracking-tight outline-none focus-visible:ring-2"
          href="/"
        >
          {t("app.name")}
        </Link>
      </div>

      <nav aria-label={t("nav.primary")} className="flex-1 px-3 py-4">
        <ul className="space-y-1">
          {NAVIGATION.map((item) => {
            const active = isNavigationItemActive(pathname, item.href, item.exact);
            const Icon = item.icon;

            return (
              <li key={item.href}>
                <Link
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "focus-visible:ring-sidebar-ring flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors outline-none focus-visible:ring-2",
                    active
                      ? "bg-sidebar-accent text-sidebar-accent-foreground"
                      : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
                  )}
                  href={item.href}
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0" />
                  <span>{t(item.key)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </aside>
  );
}
