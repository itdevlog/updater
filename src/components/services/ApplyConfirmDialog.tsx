"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ServiceType } from "@/lib/domain/types";
import { useI18n } from "@/lib/i18n/client";
import type { CommandPreview } from "@/lib/updaters/types";

import { actionErrorKey } from "../servers/api-error";

export interface ApplyTarget {
  id: string;
  name: string;
  type: ServiceType;
}

export interface ApplyConfirmDialogProps {
  open: boolean;
  targets: ApplyTarget[];
  onOpenChange: (open: boolean) => void;
  onStarted?: (batchId: string | null) => void;
}

interface PreviewGroup {
  serviceId: string;
  name: string;
  commands: CommandPreview[];
}

interface BatchProgress {
  total: number;
  finished: number;
  failed: number;
}

interface JobsResponse {
  total: number;
  jobs: Array<{ id: string; status: string }>;
}

const FINISHED_STATUSES = new Set(["succeeded", "failed", "cancelled", "interrupted"]);

function finishedCount(jobs: readonly { status: string }[]): number {
  return jobs.filter((job) => FINISHED_STATUSES.has(job.status)).length;
}

/**
 * Shows the exact commands before an update and warns that no rollback exists.
 * For a bulk selection it creates one batch and polls `GET /api/jobs?batchId=`
 * for progress. Preview is always read-only; nothing is queued until confirm.
 */
export function ApplyConfirmDialog({
  open,
  targets,
  onOpenChange,
  onStarted,
}: ApplyConfirmDialogProps) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      {open ? (
        <ApplyConfirmContent
          key={targets.map((target) => target.id).join(",")}
          onClose={() => onOpenChange(false)}
          onStarted={onStarted}
          targets={targets}
        />
      ) : null}
    </Dialog>
  );
}

interface ApplyConfirmContentProps {
  targets: ApplyTarget[];
  onClose: () => void;
  onStarted?: (batchId: string | null) => void;
}

function ApplyConfirmContent({ targets, onClose, onStarted }: ApplyConfirmContentProps) {
  const { t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [previews, setPreviews] = useState<PreviewGroup[]>([]);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [startedBatchId, setStartedBatchId] = useState<string | null>(null);
  const [startedJobId, setStartedJobId] = useState<string | null>(null);
  const [skipped, setSkipped] = useState(0);
  const [progress, setProgress] = useState<BatchProgress | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    async function load(): Promise<void> {
      try {
        const groups: PreviewGroup[] = [];
        if (targets.length === 1) {
          const target = targets[0];
          if (target === undefined) {
            return;
          }
          const response = await fetch(`/api/services/${target.id}/preview`, {
            signal: controller.signal,
          });
          if (!response.ok) {
            throw new Error(`preview failed with ${response.status}`);
          }
          const data = (await response.json()) as { preview: CommandPreview[] };
          groups.push({ serviceId: target.id, name: target.name, commands: data.preview });
        } else {
          const response = await fetch("/api/services/preview", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids: targets.map((target) => target.id) }),
            signal: controller.signal,
          });
          if (!response.ok) {
            throw new Error(`preview failed with ${response.status}`);
          }
          const data = (await response.json()) as {
            previews: Array<{ serviceId: string; preview: CommandPreview[] }>;
          };
          for (const entry of data.previews) {
            const target = targets.find((item) => item.id === entry.serviceId);
            groups.push({
              serviceId: entry.serviceId,
              name: target?.name ?? entry.serviceId,
              commands: entry.preview,
            });
          }
        }

        if (!cancelled) {
          setPreviews(groups);
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setErrorKey("services.apply.previewError");
          setLoading(false);
        }
      }
    }

    void load();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [targets]);

  useEffect(() => {
    if (startedBatchId === null) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll(): Promise<void> {
      try {
        const response = await fetch(
          `/api/jobs?batchId=${encodeURIComponent(startedBatchId ?? "")}&limit=200`,
          { signal: controller.signal },
        );
        if (!response.ok) {
          return;
        }
        const data = (await response.json()) as JobsResponse;
        if (cancelled) {
          return;
        }

        const finished = finishedCount(data.jobs);
        const failed = data.jobs.filter((job) => job.status === "failed").length;
        setProgress({ total: data.total, finished, failed });

        if (finished < data.total) {
          timer = setTimeout(() => void poll(), 2_000);
        }
      } catch {
        if (!cancelled && !controller.signal.aborted) {
          timer = setTimeout(() => void poll(), 2_000);
        }
      }
    }

    void poll();

    return () => {
      cancelled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      controller.abort();
    };
  }, [startedBatchId]);

  async function confirm(): Promise<void> {
    setErrorKey(null);
    setSubmitting(true);
    try {
      if (targets.length === 1) {
        const target = targets[0];
        if (target === undefined) {
          return;
        }
        const response = await fetch(`/api/services/${target.id}/apply`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
        });
        if (!response.ok) {
          setErrorKey(await actionErrorKey(response, "services.actions.error"));
          return;
        }
        const data = (await response.json()) as { job: { id: string } };
        setStartedJobId(data.job.id);
        onStarted?.(null);
        return;
      }

      const response = await fetch("/api/services/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "apply", ids: targets.map((target) => target.id) }),
      });
      if (!response.ok) {
        setErrorKey(await actionErrorKey(response, "services.actions.error"));
        return;
      }
      const data = (await response.json()) as {
        batchId: string;
        jobs: Array<{ id: string }>;
        skipped: string[];
      };
      setSkipped(data.skipped.length);
      setStartedBatchId(data.batchId);
      setProgress({ total: data.jobs.length, finished: 0, failed: 0 });
      onStarted?.(data.batchId);
    } catch {
      setErrorKey("services.actions.error");
    } finally {
      setSubmitting(false);
    }
  }

  const started = startedBatchId !== null || startedJobId !== null;
  const progressPercent =
    progress !== null && progress.total > 0
      ? Math.round((progress.finished / progress.total) * 100)
      : 0;

  return (
    <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{t("services.apply.title")}</DialogTitle>
        <DialogDescription>
          {targets.length === 1
            ? t("services.apply.singleDescription", { name: targets[0]?.name ?? "" })
            : t("services.apply.bulkDescription", { count: targets.length })}
        </DialogDescription>
      </DialogHeader>

      <Alert variant="destructive">
        <AlertTitle>{t("services.apply.noRollback")}</AlertTitle>
      </Alert>

      {targets.length > 1 ? (
        <p className="text-muted-foreground text-sm">{t("services.apply.bulkWarning")}</p>
      ) : null}

      {loading ? (
        <p className="text-muted-foreground text-sm">{t("services.apply.previewLoading")}</p>
      ) : null}

      {errorKey !== null && !started ? (
        <p className="text-destructive text-sm" role="alert">
          {t(errorKey)}
        </p>
      ) : null}

      {!loading
        ? previews.map((group) => (
            <div className="space-y-2" key={group.serviceId}>
              {targets.length > 1 ? (
                <h3 className="font-heading text-sm font-medium">{group.name}</h3>
              ) : null}
              {group.commands.length === 0 ? (
                <p className="text-muted-foreground text-sm">{t("services.apply.empty")}</p>
              ) : (
                <div className="rounded-lg border p-3">
                  <ol className="space-y-2">
                    {group.commands.map((command, index) => (
                      <li className="space-y-0.5" key={`${group.serviceId}-${index}`}>
                        <span className="text-muted-foreground text-xs">{command.label}</span>
                        <code className="block font-mono text-xs break-all">{command.command}</code>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </div>
          ))
        : null}

      {started ? (
        <div className="space-y-2 rounded-lg border p-3">
          <p className="text-sm font-medium">{t("services.apply.started")}</p>
          {startedBatchId !== null ? (
            <>
              <p className="text-muted-foreground font-mono text-xs">{startedBatchId}</p>
              {progress !== null ? (
                <>
                  <span className="bg-muted block h-1.5 overflow-hidden rounded-full">
                    <span
                      className="bg-primary block h-full rounded-full transition-[width]"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </span>
                  <p className="text-muted-foreground text-xs">
                    {t("services.apply.progress", {
                      finished: progress.finished,
                      total: progress.total,
                    })}
                  </p>
                </>
              ) : null}
              {skipped > 0 ? (
                <p className="text-muted-foreground text-xs">
                  {t("services.apply.skipped", { count: skipped })}
                </p>
              ) : null}
              <Link
                className={buttonVariants({ size: "sm", variant: "outline" })}
                href={`/jobs?batchId=${encodeURIComponent(startedBatchId)}`}
              >
                {t("services.apply.viewJobs")}
              </Link>
            </>
          ) : (
            <Link
              className={buttonVariants({ size: "sm", variant: "outline" })}
              href={`/jobs/${startedJobId ?? ""}`}
            >
              {t("services.apply.viewJobs")}
            </Link>
          )}
        </div>
      ) : null}

      <DialogFooter>
        <Button onClick={onClose} type="button" variant="outline">
          {started ? t("common.close") : t("common.cancel")}
        </Button>
        {!started ? (
          <Button
            disabled={submitting || loading || errorKey !== null}
            onClick={() => void confirm()}
            type="button"
          >
            {submitting ? t("services.apply.confirming") : t("services.apply.confirm")}
          </Button>
        ) : null}
      </DialogFooter>
    </DialogContent>
  );
}
