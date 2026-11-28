import type { Metadata } from "next";

import { LocaleToggle } from "@/components/layout/LocaleToggle";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { safeNextPath } from "@/lib/auth/next-path";
import { getDb } from "@/lib/db";
import { getLocale, t } from "@/lib/i18n/server";

import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale(getDb());

  return { title: t(locale, "login.metaTitle") };
}

interface LoginPageProps {
  searchParams: Promise<{ next?: string | string[] }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const locale = await getLocale(getDb());

  return (
    <main className="relative flex min-h-screen items-center justify-center p-4">
      <div className="absolute top-4 right-4 flex items-center gap-1">
        <LocaleToggle />
        <ThemeToggle />
      </div>

      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-xl">{t(locale, "login.title")}</CardTitle>
          <CardDescription>{t(locale, "login.description")}</CardDescription>
        </CardHeader>
        <CardContent>
          <LoginForm nextPath={safeNextPath(params.next)} />
        </CardContent>
      </Card>
    </main>
  );
}
