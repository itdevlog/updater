"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

const ERROR_WRONG_PASSWORD = "Неверный пароль.";
const ERROR_RATE_LIMITED = "Слишком много попыток. Попробуйте позже.";
const ERROR_GENERIC = "Не удалось войти. Попробуйте ещё раз.";
const ERROR_NETWORK = "Не удалось связаться с сервером.";

export interface LoginFormProps {
  nextPath: string;
}

export function LoginForm({ nextPath }: LoginFormProps) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setPending(true);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });

      if (response.ok) {
        router.replace(nextPath);
        router.refresh();
        return;
      }

      if (response.status === 401) {
        setError(ERROR_WRONG_PASSWORD);
      } else if (response.status === 429) {
        setError(ERROR_RATE_LIMITED);
      } else {
        setError(ERROR_GENERIC);
      }
    } catch {
      setError(ERROR_NETWORK);
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit}>
      <div className="space-y-1">
        <label className="block text-sm font-medium" htmlFor="password">
          Пароль
        </label>
        <input
          aria-describedby={error === null ? undefined : "login-error"}
          aria-invalid={error !== null}
          autoComplete="current-password"
          autoFocus
          className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm outline-none focus:border-gray-500 focus:ring-2 focus:ring-gray-300 disabled:opacity-60"
          disabled={pending}
          id="password"
          name="password"
          onChange={(event) => setPassword(event.target.value)}
          required
          type="password"
          value={password}
        />
      </div>

      {error !== null ? (
        <p className="text-sm text-red-600" id="login-error" role="alert">
          {error}
        </p>
      ) : null}

      <button
        className="w-full rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-60"
        disabled={pending}
        type="submit"
      >
        {pending ? "Вход…" : "Войти"}
      </button>
    </form>
  );
}
