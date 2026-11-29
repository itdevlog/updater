"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n/client";

import { actionErrorKey } from "../servers/api-error";

type FoundState = "enabled" | "ignored";

export interface FoundActionsProps {
  serviceId: string;
}

/**
 * Enables or ignores a discovered service. The state route belongs to the
 * service detail task, so this component only depends on its API contract.
 */
export function FoundActions({ serviceId }: FoundActionsProps) {
  const { t } = useI18n();
  const router = useRouter();
  const [pending, setPending] = useState<FoundState | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function setState(next: FoundState): Promise<void> {
    setError(null);
    setPending(next);
    try {
      const response = await fetch(`/api/services/${serviceId}/state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: next }),
      });
      if (!response.ok) {
        setError(await actionErrorKey(response, "found.action.error"));
        return;
      }
      router.refresh();
    } catch {
      setError(t("found.action.error"));
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap justify-end gap-1">
        <Button
          disabled={pending !== null}
          onClick={() => void setState("enabled")}
          size="sm"
          type="button"
        >
          {pending === "enabled" ? t("found.enabling") : t("found.enable")}
        </Button>
        <Button
          disabled={pending !== null}
          onClick={() => void setState("ignored")}
          size="sm"
          type="button"
          variant="outline"
        >
          {pending === "ignored" ? t("found.ignoring") : t("found.ignore")}
        </Button>
        <Link
          className={buttonVariants({ size: "sm", variant: "ghost" })}
          href={`/services/${serviceId}`}
        >
          {t("found.configure")}
        </Link>
      </div>
      {error !== null ? (
        <p className="text-destructive text-xs" role="alert">
          {t(error)}
        </p>
      ) : null}
    </div>
  );
}
