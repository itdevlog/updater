import { Boxes, KeyRound, LayoutDashboard, ListChecks, Server, Settings } from "lucide-react";

export const NAVIGATION = [
  { href: "/", key: "nav.overview", icon: LayoutDashboard, exact: true },
  { href: "/servers", key: "nav.servers", icon: Server, exact: false },
  { href: "/keys", key: "nav.keys", icon: KeyRound, exact: false },
  { href: "/services", key: "nav.services", icon: Boxes, exact: false },
  { href: "/jobs", key: "nav.jobs", icon: ListChecks, exact: false },
  { href: "/settings", key: "nav.settings", icon: Settings, exact: false },
] as const;

export function isNavigationItemActive(
  pathname: string | null,
  href: string,
  exact: boolean,
): boolean {
  if (pathname === null) {
    return false;
  }
  if (exact) {
    return pathname === href;
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}
