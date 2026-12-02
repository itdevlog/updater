"use client";

import { useEffect, useState } from "react";
import { Ban, CheckCircle2, Clock3, LoaderCircle, OctagonAlert, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useI18n } from "@/lib/i18n/client";

export interface JobStatusBadgeProps {
  status: string;
  cancelRequested?: boolean;
  className?: string;
}

export function JobStatusBadge({
  status,
  cancelRequested = false,
  className,
}: JobStatusBadgeProps) {
  const { t } = useI18n();
  const effective = status === "running" && cancelRequested ? "cancelling" : status;

  return (
    <Badge className={className} variant={variantFor(status)}>
      {statusIcon(effective, status === "running")}
      {t(`jobs.status.${knownStatus(effective)}`)}
    </Badge>
  );
}

/**
 * Elapsed time is derived from real timestamps only. Running jobs update once a
 * second; terminal jobs freeze at their finished time.
 */
export function JobElapsed({
  startedAt,
  finishedAt,
  status,
}: {
  startedAt: number | null;
  finishedAt: number | null;
  status: string;
}) {
  const [now, setNow] = useState(() => Date.now());
  const active = status === "running" && finishedAt === null;

  useEffect(() => {
    if (!active) {
      return;
    }

    const timer = setInterval(() => setNow(Date.now()), 1_000);

    return () => clearInterval(timer);
  }, [active]);

  if (startedAt === null) {
    return <span className="text-muted-foreground">—</span>;
  }

  const end = finishedAt ?? (active ? now : startedAt);

  return <span className="font-mono text-xs">{formatElapsed(Math.max(0, end - startedAt))}</span>;
}

function formatElapsed(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1_000);
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const rest = seconds % 60;

  return [hours, minutes, rest].map((part) => String(part).padStart(2, "0")).join(":");
}

function knownStatus(status: string): string {
  return [
    "queued",
    "running",
    "succeeded",
    "failed",
    "interrupted",
    "cancelled",
    "cancelling",
  ].includes(status)
    ? status
    : "unknown";
}

function variantFor(status: string): "default" | "destructive" | "secondary" | "outline" {
  if (status === "succeeded") {
    return "default";
  }
  if (status === "failed" || status === "interrupted") {
    return "destructive";
  }
  if (status === "running") {
    return "secondary";
  }

  return "outline";
}

function statusIcon(status: string, spinning: boolean) {
  const className = spinning ? "animate-spin" : undefined;

  switch (status) {
    case "succeeded":
      return <CheckCircle2 aria-hidden="true" className={className} />;
    case "failed":
      return <XCircle aria-hidden="true" className={className} />;
    case "interrupted":
      return <OctagonAlert aria-hidden="true" className={className} />;
    case "cancelled":
    case "cancelling":
      return <Ban aria-hidden="true" className={className} />;
    case "running":
      return <LoaderCircle aria-hidden="true" className={className} />;
    default:
      return <Clock3 aria-hidden="true" className={className} />;
  }
}
