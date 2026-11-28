import type { Metadata } from "next";

import { safeNextPath } from "@/lib/auth/next-path";

import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: "Вход — Updater Dashboard",
};

interface LoginPageProps {
  searchParams: Promise<{ next?: string | string[] }>;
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
