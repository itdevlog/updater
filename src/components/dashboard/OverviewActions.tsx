"use client";

import { RefreshCw, ScanLine } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { actionErrorKey } from "@/components/servers/api-error";
import { useI18n } from "@/lib/i18n/client";

type ServerAction = "scan" | "check";

const ENDPOINTS: Record<ServerAction, string> = {
  scan: "scan",
  check: "check",
};

/** Queues a check for every server (plus apt checks where available). */
export function CheckAllButton() {
  const { t } = useI18n();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(): Promise<void> {
    setError(null);
    setNotice(null);
    setPending(true);
    try {
      const response = await fetch("/api/servers/check-all", { method: "POST" });
      if (!response.ok) {
        setError(await actionErrorKey(response, "overview.checkAll.error"));
        return;
      }

      const body = (await response.json()) as {
        jobs?: unknown[];
        skipped?: { check?: number; aptCheck?: number };
      };
      const created = Array.isArray(body.jobs) ? body.jobs.length : 0;
      const skipped = (body.skipped?.check ?? 0) + (body.skipped?.aptCheck ?? 0);
      const createdMessage = t("overview.checkAll.started", { count: created });

      setNotice(
        skipped === 0
          ? createdMessage
          : `${createdMessage} ${t("overview.checkAll.skipped", { count: skipped })}`,
      );
      router.refresh();
    } catch {
      setError("overview.checkAll.error");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <Button disabled={pending} onClick={() => void run()} type="button">
        <RefreshCw aria-hidden="true" />
        {pending ? t("overview.checkAll.pending") : t("overview.checkAll.action")}
      </Button>
      {notice !== null ? (
        <p className="text-muted-foreground text-xs" role="status">
          {notice}
        </p>
      ) : null}
      {error !== null ? (
        <p className="text-destructive text-xs" role="alert">
          {t(error)}
        </p>
      ) : null}
    </div>
  );
}

export interface ServerQuickActionsProps {
  serverId: string;
  serverName: string;
  disabled?: boolean;
  disabledTitle?: string;
}

/** Per-row scan/check shortcuts on the overview server table. */
export function ServerQuickActions({
  serverId,
  serverName,
  disabled = false,
  disabledTitle,
}: ServerQuickActionsProps) {
  const { t } = useI18n();
  const router = useRouter();
  const [pending, setPending] = useState<ServerAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: ServerAction): Promise<void> {
    setError(null);
    setPending(action);
    try {
      const response = await fetch(`/api/servers/${serverId}/${ENDPOINTS[action]}`, {
        method: "POST",
      });
      if (!response.ok) {
        setError(await actionErrorKey(response, "overview.actions.error"));
        return;
      }
      router.refresh();
    } catch {
      setError("overview.actions.error");
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex justify-end gap-1">
        <Button
          aria-label={`${t("overview.actions.scan")}: ${serverName}`}
          disabled={pending !== null || disabled}
          onClick={() => void run("scan")}
          size="sm"
          title={disabledTitle}
          type="button"
          variant="outline"
        >
          <ScanLine aria-hidden="true" />
          {pending === "scan" ? t("overview.actions.scanning") : t("overview.actions.scan")}
        </Button>
        <Button
          aria-label={`${t("overview.actions.check")}: ${serverName}`}
          disabled={pending !== null || disabled}
          onClick={() => void run("check")}
          size="sm"
          title={disabledTitle}
          type="button"
          variant="outline"
        >
          <RefreshCw aria-hidden="true" />
          {pending === "check" ? t("overview.actions.checking") : t("overview.actions.check")}
        </Button>
      </div>
      {error !== null ? (
        <p className="text-destructive text-xs" role="alert">
          {t(error)}
        </p>
      ) : null}
    </div>
  );
}
