"use client";

import { X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useI18n } from "@/lib/i18n/client";

import { Header } from "./Header";
import { Sidebar } from "./Sidebar";

export interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const { t } = useI18n();
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="bg-background min-h-screen">
      <a
        className="focus:bg-background focus:ring-ring/50 sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-50 focus:rounded-md focus:px-3 focus:py-2 focus:text-sm focus:ring-3 focus:outline-none"
        href="#main-content"
      >
        {t("nav.skipToContent")}
      </a>

      <Sidebar className="fixed inset-y-0 left-0 z-40 hidden md:flex" />

      <Dialog open={mobileOpen} onOpenChange={setMobileOpen}>
        <DialogContent
          className="top-0 left-0 h-full w-64 max-w-none translate-x-0 translate-y-0 gap-0 rounded-none p-0 ring-0 sm:max-w-none md:hidden"
          showCloseButton={false}
        >
          <DialogTitle className="sr-only">{t("nav.primary")}</DialogTitle>
          <Sidebar onNavigate={() => setMobileOpen(false)} />
          <Button
            aria-label={t("nav.closeMenu")}
            className="absolute top-2 right-2"
            onClick={() => setMobileOpen(false)}
            size="icon-sm"
            variant="ghost"
          >
            <X aria-hidden="true" />
          </Button>
        </DialogContent>
      </Dialog>

      <div className="flex min-h-screen flex-col md:pl-64">
        <Header onOpenMenu={() => setMobileOpen(true)} />
        <main className="flex-1 p-4 md:p-6 lg:p-8" id="main-content">
          {children}
        </main>
      </div>
    </div>
  );
}
