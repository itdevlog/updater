"use client";

import { ThemeProvider } from "next-themes";
import type { ReactNode } from "react";

import { Toaster } from "@/components/ui/sonner";
import { I18nProvider } from "@/lib/i18n/client";
import type { Locale } from "@/lib/i18n/config";

export interface ProvidersProps {
  locale: Locale;
  children: ReactNode;
}

export function Providers({ locale, children }: ProvidersProps) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <I18nProvider locale={locale}>
        {children}
        <Toaster position="top-right" richColors closeButton />
      </I18nProvider>
    </ThemeProvider>
  );
}
