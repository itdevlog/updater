import type { Metadata } from "next";

import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: "Вход — Updater Dashboard",
};

interface LoginPageProps {
  searchParams: Promise<{ next?: string | string[] }>;
}

/**
 * Only same-origin relative paths are accepted as post-login destinations,
 * so a crafted `?next=` value cannot redirect off-site.
 */
function safeNextPath(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (candidate === undefined || !candidate.startsWith("/") || candidate.startsWith("//")) {
    return "/";
  }
  if (candidate.includes("\\")) {
    return "/";
  }

  try {
    const url = new URL(candidate, "http://internal.local");
    if (url.origin !== "http://internal.local") {
      return "/";
    }
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col justify-center gap-6 p-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">Вход</h1>
        <p className="text-sm text-gray-600">Введите пароль администратора.</p>
      </div>
      <LoginForm nextPath={safeNextPath(params.next)} />
    </main>
  );
}
