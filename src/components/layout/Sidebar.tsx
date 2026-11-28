"use client";

import {
  Activity,
  LayoutDashboard,
  ListChecks,
  Server,
  Settings,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { useI18n } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

interface NavItem {
  href: string;
  labelKey: string;
  icon: LucideIcon;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", labelKey: "nav.overview", icon: LayoutDashboard },
  { href: "/servers", labelKey: "nav.servers", icon: Server },
  { href: "/jobs", labelKey: "nav.jobs", icon: ListChecks },
  { href: "/settings", labelKey: "nav.settings", icon: Settings },
];

export function isNavItemActive(href: string, pathname: string): boolean {
  if (href === "/") {
    return pathname === "/";
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function navItemForPath(pathname: string): NavItem | undefined {
  return NAV_ITEMS.find((item) => isNavItemActive(item.href, pathname));
}

export interface SidebarProps {
  className?: string;
  onNavigate?: () => void;
}

export function Sidebar({ className, onNavigate }: SidebarProps) {
  const { t } = useI18n();
  const pathname = usePathname();

  return (
    <aside
      className={cn(
        "bg-sidebar text-sidebar-foreground flex h-full w-64 flex-col gap-4 border-r p-3",
        className,
      )}
    >
      <Link
        className="focus-visible:ring-sidebar-ring/50 flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-semibold outline-none focus-visible:ring-3"
        href="/"
        onClick={onNavigate}
      >
        <Activity aria-hidden="true" className="size-5" />
        <span>{t("common.appName")}</span>
      </Link>

      <nav aria-label={t("nav.primary")} className="flex flex-col gap-1">
        {NAV_ITEMS.map((item) => {
          const active = isNavItemActive(item.href, pathname);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "focus-visible:ring-sidebar-ring/50 flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors outline-none focus-visible:ring-3",
                active
                  ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                  : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
              )}
              href={item.href}
              onClick={onNavigate}
            >
              <Icon aria-hidden="true" className="size-4" />
              <span>{t(item.labelKey)}</span>
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
