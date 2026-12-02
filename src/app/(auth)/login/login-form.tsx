"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/lib/i18n/client";

interface LoginFormProps {
  nextPath: string;
}

export function LoginForm({ nextPath }: LoginFormProps) {
  const router = useRouter();
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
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
        const destination = safeDestination(nextPath);
        router.replace(destination);
        router.refresh();
        return;
      }

      if (response.status === 429) {
        setErrorKey("login.error.rateLimited");
      } else if (response.status === 401) {
        setErrorKey("login.error.invalidPassword");
      } else {
        setErrorKey("login.error.generic");
      }
    } catch {
      setErrorKey("login.error.network");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit} noValidate>
      <div className="space-y-2">
        <Label htmlFor="password">{t("login.passwordLabel")}</Label>
        <Input
          aria-describedby={errorKey === null ? undefined : "login-error"}
          aria-invalid={errorKey !== null}
          autoComplete="current-password"
          autoFocus
          className="h-10"
          disabled={pending}
          id="password"
          name="password"
          onChange={(event) => setPassword(event.target.value)}
          required
          type="password"
          value={password}
        />
      </div>

      {errorKey !== null && (
        <Alert id="login-error" variant="destructive">
          <AlertDescription>{t(errorKey)}</AlertDescription>
        </Alert>
      )}

      <Button className="h-10 w-full" disabled={pending || password.length === 0} type="submit">
        {pending ? t("login.submitting") : t("login.submit")}
      </Button>
    </form>
  );
}

function safeDestination(value: string): string {
  return value.startsWith("/") && !value.startsWith("//") && !value.includes("\\") ? value : "/";
}
