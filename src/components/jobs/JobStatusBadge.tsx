"use client";

import { Badge } from "@/components/ui/badge";
import type { JobStatus } from "@/lib/domain/job";
import { useI18n } from "@/lib/i18n/client";

export interface JobStatusBadgeProps {
  status: JobStatus;
  className?: string;
}

function variantFor(status: JobStatus): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "succeeded":
      return "default";
    case "running":
      return "secondary";
    case "failed":
    case "interrupted":
      return "destructive";
    default:
      return "outline";
  }
}

/** Localized status pill shared by the jobs table and the job detail page. */
export function JobStatusBadge({ status, className }: JobStatusBadgeProps) {
  const { t } = useI18n();

  return (
    <Badge className={className} variant={variantFor(status)}>
      {t(`jobs.status.${status}`)}
    </Badge>
  );
}
