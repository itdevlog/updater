"use client";

import { ArrowLeft, PackageSearch, RefreshCw, ScanLine } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ServerRow } from "@/lib/db/schema";
import { formatDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";

import { actionErrorKey } from "./api-error";

type ServerAction = "scan" | "check" | "apt";

const ACTION_ENDPOINTS: Record<ServerAction, string> = {
  scan: "scan",
  check: "check",
  apt: "apt/check",
};

function statusVariant(status: string): "default" | "destructive" | "outline" {
  if (status === "online") {
    return "default";
  }
  if (status === "offline") {
    return "destructive";
  }
  return "outline";
}

export interface ServerHeaderProps {
  server: ServerRow;
}

/** Server identity, discovery facts and the queueable scan/check actions. */
export function ServerHeader({ server }: ServerHeaderProps) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [pending, setPending] = useState<ServerAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  const unconfirmed = server.hostKeyFingerprint === null;
  const os = [server.osName, server.osVersion].filter(Boolean).join(" ");
  const lastSeen =
    server.lastSeenAt === null ? t("servers.never") : formatDateTime(server.lastSeenAt, locale);
  const disabledTitle = unconfirmed ? t("servers.detail.noFingerprint") : undefined;

  async function run(action: ServerAction): Promise<void> {
    setError(null);
    setPending(action);
    try {
      const response = await fetch(`/api/servers/${server.id}/${ACTION_ENDPOINTS[action]}`, {
        method: "POST",
      });
      if (!response.ok) {
        setError(await actionErrorKey(response, "servers.detail.action.error"));
        return;
      }
      router.refresh();
    } catch {
      setError(t("servers.detail.action.error"));
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="space-y-3">
      <Link
        className="text-muted-foreground inline-flex items-center gap-1 text-xs underline-offset-4 hover:underline"
        href="/servers"
      >
        <ArrowLeft aria-hidden="true" className="size-3.5" />
        {t("servers.detail.back")}
      </Link>

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-heading text-2xl font-semibold tracking-tight">{server.name}</h1>
            <Badge variant={statusVariant(server.status)}>
              {t(`servers.status.${server.status}`)}
            </Badge>
          </div>

          <p className="text-muted-foreground font-mono text-xs">
            {server.username}@{server.host}:{server.port}
          </p>

          <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span>
              {t("servers.detail.os")}: {os === "" ? "—" : os}
            </span>
            <span>
              {t("servers.detail.docker")}: {server.dockerVersion ?? "—"}
            </span>
            <span>
              {t("servers.detail.compose")}: {server.composeVersion ?? "—"}
            </span>
            <span>
              {t("servers.detail.lastSeen")}: {lastSeen}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            disabled={pending !== null || unconfirmed}
            onClick={() => void run("scan")}
            title={disabledTitle}
            type="button"
            variant="outline"
          >
            <ScanLine aria-hidden="true" />
            {pending === "scan" ? t("servers.detail.scanning") : t("servers.detail.scan")}
          </Button>
          <Button
            disabled={pending !== null || unconfirmed}
            onClick={() => void run("check")}
            title={disabledTitle}
            type="button"
            variant="outline"
          >
            <RefreshCw aria-hidden="true" />
            {pending === "check" ? t("servers.detail.checkingAll") : t("servers.detail.checkAll")}
          </Button>
          <Button
            disabled={pending !== null || unconfirmed}
            onClick={() => void run("apt")}
            title={disabledTitle}
            type="button"
            variant="outline"
          >
            <PackageSearch aria-hidden="true" />
            {pending === "apt"
              ? t("servers.detail.checkingPackages")
              : t("servers.detail.checkPackages")}
          </Button>
        </div>
      </div>

      {unconfirmed ? (
        <Alert>
          <AlertTitle>{t("servers.detail.noFingerprint")}</AlertTitle>
        </Alert>
      ) : null}

      {error !== null ? (
        <p className="text-destructive text-sm" role="alert">
          {t(error)}
        </p>
      ) : null}
    </div>
  );
}
