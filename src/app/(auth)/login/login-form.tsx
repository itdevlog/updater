"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/lib/i18n/client";

const ERROR_WRONG_PASSWORD = "login.errors.wrongPassword";
const ERROR_RATE_LIMITED = "login.errors.rateLimited";
const ERROR_GENERIC = "login.errors.generic";
const ERROR_NETWORK = "login.errors.network";

export interface LoginFormProps {
  nextPath: string;
}

export function LoginForm({ nextPath }: LoginFormProps) {
  const { t } = useI18n();
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setErrorKey(null);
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
        setErrorKey(ERROR_WRONG_PASSWORD);
      } else if (response.status === 429) {
        setErrorKey(ERROR_RATE_LIMITED);
      } else {
        setErrorKey(ERROR_GENERIC);
      }
    } catch {
      setErrorKey(ERROR_NETWORK);
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit}>
      <div className="space-y-2">
        <Label htmlFor="password">{t("login.password")}</Label>
        <Input
          aria-describedby={errorKey === null ? undefined : "login-error"}
          aria-invalid={errorKey !== null}
          autoComplete="current-password"
          autoFocus
          disabled={pending}
          id="password"
          name="password"
          onChange={(event) => setPassword(event.target.value)}
          required
          type="password"
          value={password}
        />
      </div>

      {errorKey !== null ? (
        <p className="text-destructive text-sm" id="login-error" role="alert">
          {t(errorKey)}
        </p>
      ) : null}

      <Button className="w-full" disabled={pending} type="submit">
        {pending ? t("login.pending") : t("login.submit")}
      </Button>
    </form>
  );
}
