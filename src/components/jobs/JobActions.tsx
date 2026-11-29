"use client";

import { Download, RotateCcw, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import type { JobKind, JobStatus } from "@/lib/domain/job";
import { useI18n } from "@/lib/i18n/client";

const CANCELLABLE_KINDS: ReadonlySet<JobKind> = new Set(["scan", "check", "apt_check"]);
const RETRYABLE_STATUSES: ReadonlySet<JobStatus> = new Set(["failed", "interrupted", "cancelled"]);

export interface JobActionsProps {
  jobId: string;
  kind: JobKind;
  status: JobStatus;
}

async function errorKey(response: Response): Promise<string> {
  if (response.status === 503) {
    return "jobs.action.workerUnavailable";
  }

  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "error" in body) {
      const error = (body as { error?: unknown }).error;
      if (typeof error === "object" && error !== null && "code" in error) {
        const code = (error as { code?: unknown }).code;
        if (typeof code === "string") {
          return `errors.${code}`;
        }
      }
    }
  } catch {
    // Fall through to the generic action error.
  }

  return "jobs.action.error";
}

/** Cancel/retry controls and the log download, shown on the job detail page. */
export function JobActions({ jobId, kind, status }: JobActionsProps) {
  const { t } = useI18n();
  const router = useRouter();
  const [pending, setPending] = useState<"cancel" | "retry" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const active = status === "queued" || status === "running";
  const cancellable = active && CANCELLABLE_KINDS.has(kind);
  const retryable = RETRYABLE_STATUSES.has(status);

  async function cancel(): Promise<void> {
    setError(null);
    setPending("cancel");
    try {
      const response = await fetch(`/api/jobs/${jobId}/cancel`, { method: "POST" });
      if (!response.ok) {
        setError(await errorKey(response));
        return;
      }
      router.refresh();
    } catch {
      setError("jobs.action.error");
    } finally {
      setPending(null);
    }
  }

  async function retry(): Promise<void> {
    setError(null);
    setPending("retry");
    try {
      const response = await fetch(`/api/jobs/${jobId}/retry`, { method: "POST" });
      if (!response.ok) {
        setError(await errorKey(response));
        return;
      }
      const body = (await response.json()) as { job?: { id?: unknown } };
      const nextId = body.job?.id;
      if (typeof nextId === "string" && nextId !== "") {
        router.push(`/jobs/${nextId}`);
      } else {
        router.refresh();
      }
    } catch {
      setError("jobs.action.error");
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <div className="flex flex-wrap gap-2">
        <a
          className={buttonVariants({ size: "sm", variant: "outline" })}
          download={`job-${jobId}.log`}
          href={`/api/jobs/${jobId}/logs/download`}
        >
          <Download aria-hidden="true" />
          {t("jobs.log.download")}
        </a>

        {cancellable ? (
          <Button
            disabled={pending !== null}
            onClick={() => void cancel()}
            size="sm"
            type="button"
            variant="destructive"
          >
            <XCircle aria-hidden="true" />
            {pending === "cancel" ? t("jobs.cancelling") : t("jobs.cancel")}
          </Button>
        ) : null}

        {retryable ? (
          <Button disabled={pending !== null} onClick={() => void retry()} size="sm" type="button">
            <RotateCcw aria-hidden="true" />
            {pending === "retry" ? t("jobs.retrying") : t("jobs.retry")}
          </Button>
        ) : null}
      </div>

      {error !== null ? (
        <p className="text-destructive text-sm" role="alert">
          {t(error)}
        </p>
      ) : null}
    </div>
  );
}
