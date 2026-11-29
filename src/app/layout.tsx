import type { Metadata } from "next";
import { Geist } from "next/font/google";

import { Providers } from "@/components/providers";
import { getDb } from "@/lib/db";
import { getLocale, t } from "@/lib/i18n/server";
import { cn } from "@/lib/utils";

import "./globals.css";

export const dynamic = "force-dynamic";

const geist = Geist({ subsets: ["latin"], variable: "--font-sans" });

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale(getDb());

  return {
    title: t(locale, "common.appName"),
    description: t(locale, "common.appDescription"),
  };
}

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const locale = await getLocale(getDb());

  return (
    <html className={cn("font-sans", geist.variable)} lang={locale} suppressHydrationWarning>
      <body className="bg-background text-foreground min-h-screen antialiased">
        <Providers locale={locale}>{children}</Providers>
      </body>
    </html>
  );
}
