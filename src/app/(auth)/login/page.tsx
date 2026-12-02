import { getDb } from "@/lib/db";
import { t } from "@/lib/i18n/config";
import { getLocale } from "@/lib/i18n/server";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

interface LoginPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const nextPath = safeNextPath(Array.isArray(params.next) ? params.next[0] : params.next);
  const locale = await getLocale(getDb());

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 p-6">
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">{t(locale, "login.title")}</h1>
        <p className="text-muted-foreground text-sm">{t(locale, "login.description")}</p>
      </header>
      <LoginForm nextPath={nextPath} />
    </main>
  );
}

/** Only same-origin absolute paths are accepted as post-login destinations. */
function safeNextPath(value: string | undefined): string {
  if (value === undefined || value.length === 0) {
    return "/";
  }

  try {
    const base = new URL("http://updater.local");
    const target = new URL(value, base);
    if (target.origin !== base.origin) {
      return "/";
    }
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return "/";
  }
}
