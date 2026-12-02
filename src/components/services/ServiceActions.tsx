"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { Service } from "@/lib/domain/service";
import type { ServiceState } from "@/lib/domain/types";
import { useI18n } from "@/lib/i18n/client";
import type { ApplyRiskView } from "@/lib/views/service-detail-state";
import {
  ApplyConfirmDialog,
  type ApplyConfirmItem,
  type ApplyPreviewPayload,
  type ApplyQueuedResult,
} from "./ApplyConfirmDialog";

export interface ServiceActionsProps {
  service: Service;
  serverName: string;
  eligibility: {
    eligible: boolean;
    code: string | null;
    reasonKey: string | null;
  };
  lastSuccessfulCheckAt: number | null;
  risks: ApplyRiskView[];
  timezone: string;
}

interface QueueNotice {
  jobId?: string;
  batchId: string | null;
  duplicate: boolean;
}

/**
 * Lifecycle and update actions for one service. Apply always opens the preview
 * dialog first; the queued notice links to the job/batch and never implies the
 * remote update has completed.
 */
export function ServiceActions({
  service,
  serverName,
  eligibility,
  lastSuccessfulCheckAt,
  risks,
  timezone,
}: ServiceActionsProps) {
  const { t } = useI18n();
  const router = useRouter();
  const [busy, setBusy] = useState<"check" | "state" | "delete" | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<QueueNotice | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<ApplyPreviewPayload | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  async function checkNow() {
    setBusy("check");
    setErrorKey(null);
    setNotice(null);

    try {
      const response = await fetch(`/api/services/${service.id}/check`, { method: "POST" });
      if (!response.ok) {
        setErrorKey(await errorKeyFor(response, "serviceDetail.actions.error"));
        return;
      }

      const body = (await response.json()) as {
        outcome: string;
        job: { id: string };
      };
      setNotice({
        jobId: body.job.id,
        batchId: null,
        duplicate: body.outcome === "duplicate",
      });
      router.refresh();
    } catch {
      setErrorKey("serviceDetail.actions.error");
    } finally {
      setBusy(null);
    }
  }

  async function openPreview() {
    if (!eligibility.eligible) {
      return;
    }

    setPreviewLoading(true);
    setErrorKey(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/services/${service.id}/preview`, {
        cache: "no-store",
      });
      if (!response.ok) {
        setErrorKey(await errorKeyFor(response, "serviceDetail.apply.error"));
        return;
      }

      setPreview((await response.json()) as ApplyPreviewPayload);
      setPreviewOpen(true);
    } catch {
      setErrorKey("serviceDetail.apply.error");
    } finally {
      setPreviewLoading(false);
    }
  }

  async function changeState(state: ServiceState) {
    setBusy("state");
    setErrorKey(null);
    setNotice(null);

    try {
      const response = await fetch(`/api/services/${service.id}/state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state }),
      });
      if (!response.ok) {
        setErrorKey(await errorKeyFor(response, "serviceDetail.actions.error"));
        return;
      }

      router.refresh();
    } catch {
      setErrorKey("serviceDetail.actions.error");
    } finally {
      setBusy(null);
    }
  }

  async function removeService() {
    setBusy("delete");
    setErrorKey(null);

    try {
      const response = await fetch(`/api/services/${service.id}`, { method: "DELETE" });
      if (!response.ok) {
        setErrorKey(await errorKeyFor(response, "serviceDetail.actions.error"));
        return;
      }

      setDeleteOpen(false);
      router.push(`/servers/${service.serverId}`);
      router.refresh();
    } catch {
      setErrorKey("serviceDetail.actions.error");
    } finally {
      setBusy(null);
    }
  }

  function queued(result: ApplyQueuedResult) {
    const duplicate =
      result.createdCount === 0 && result.items.every((item) => item.outcome === "skipped");
    setNotice({
      jobId: result.jobId,
      batchId: result.batchId,
      duplicate,
    });
    const href =
      result.batchId !== null
        ? `/jobs?batchId=${encodeURIComponent(result.batchId)}`
        : result.jobId === undefined
          ? null
          : `/jobs/${encodeURIComponent(result.jobId)}`;
    toast.success(t("serviceDetail.actions.queued"), {
      description: duplicate ? t("serviceDetail.actions.duplicate") : undefined,
      action:
        href === null
          ? undefined
          : {
              label:
                result.batchId !== null
                  ? t("serviceDetail.apply.openBatch")
                  : t("serviceDetail.actions.openJob"),
              onClick: () => router.push(href),
            },
    });
    router.refresh();
  }

  const item: ApplyConfirmItem = {
    id: service.id,
    serviceName: service.name,
    serverName,
    type: service.type,
    eligible: eligibility.eligible,
    reasonKey: eligibility.reasonKey,
    lastSuccessfulCheckAt,
    risks,
    preview,
  };

  return (
    <section className="space-y-3 rounded-xl border p-4">
      <h2 className="text-sm font-medium">{t("serviceDetail.actions.title")}</h2>

      <div className="flex flex-wrap gap-2">
        <Button disabled={busy !== null} onClick={checkNow} type="button" variant="outline">
          {busy === "check"
            ? t("serviceDetail.actions.checking")
            : t("serviceDetail.actions.check")}
        </Button>
        <Button
          disabled={!eligibility.eligible || previewLoading || busy !== null}
          onClick={openPreview}
          type="button"
        >
          {previewLoading ? t("serviceDetail.apply.confirming") : t("serviceDetail.actions.apply")}
        </Button>
        {service.state !== "enabled" && (
          <Button
            disabled={busy !== null}
            onClick={() => changeState("enabled")}
            type="button"
            variant="outline"
          >
            {t("serviceDetail.actions.enable")}
          </Button>
        )}
        {service.state !== "disabled" && (
          <Button
            disabled={busy !== null}
            onClick={() => changeState("disabled")}
            type="button"
            variant="outline"
          >
            {t("serviceDetail.actions.disable")}
          </Button>
        )}
        {service.state !== "ignored" && (
          <Button
            disabled={busy !== null}
            onClick={() => changeState("ignored")}
            type="button"
            variant="outline"
          >
            {t("serviceDetail.actions.ignore")}
          </Button>
        )}
        {service.state !== "enabled" && (
          <Button
            disabled={busy !== null}
            onClick={() => setDeleteOpen(true)}
            type="button"
            variant="destructive"
          >
            {t("serviceDetail.actions.delete")}
          </Button>
        )}
      </div>

      {!eligibility.eligible && eligibility.reasonKey !== null && (
        <p className="text-muted-foreground text-sm">{t(eligibility.reasonKey)}</p>
      )}

      {notice !== null && (
        <Alert>
          <AlertDescription className="space-y-1">
            <p>
              {notice.duplicate
                ? t("serviceDetail.actions.duplicate")
                : t("serviceDetail.actions.queued")}
            </p>
            <p className="flex flex-wrap gap-3">
              {notice.jobId !== undefined && (
                <Link
                  className="underline underline-offset-4"
                  href={`/jobs/${encodeURIComponent(notice.jobId)}`}
                >
                  {t("serviceDetail.actions.openJob")}
                </Link>
              )}
              {notice.batchId !== null && (
                <Link
                  className="underline underline-offset-4"
                  href={`/jobs?batchId=${encodeURIComponent(notice.batchId)}`}
                >
                  {t("serviceDetail.apply.openBatch")}
                </Link>
              )}
            </p>
          </AlertDescription>
        </Alert>
      )}

      {errorKey !== null && (
        <Alert aria-live="polite" variant="destructive">
          <AlertDescription>{t(errorKey)}</AlertDescription>
        </Alert>
      )}

      <ApplyConfirmDialog
        items={[item]}
        onOpenChange={setPreviewOpen}
        onQueued={queued}
        open={previewOpen}
        timezone={timezone}
      />

      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!open && busy !== "delete") {
            setDeleteOpen(false);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("serviceDetail.actions.deleteTitle")}</DialogTitle>
            <DialogDescription>
              {t("serviceDetail.actions.deleteDescription", { name: service.name })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button
              autoFocus
              disabled={busy === "delete"}
              onClick={() => setDeleteOpen(false)}
              type="button"
              variant="outline"
            >
              {t("serviceDetail.actions.deleteCancel")}
            </Button>
            <Button
              disabled={busy === "delete"}
              onClick={removeService}
              type="button"
              variant="destructive"
            >
              {busy === "delete"
                ? t("serviceDetail.actions.deleting")
                : t("serviceDetail.actions.deleteConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

async function errorKeyFor(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { code?: string } };
    return body.error?.code === undefined ? fallback : `errors.${body.error.code}`;
  } catch {
    return fallback;
  }
}
