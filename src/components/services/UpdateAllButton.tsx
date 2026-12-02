"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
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
import { useI18n } from "@/lib/i18n/client";

type Outcome = "created" | "skipped" | "unsupported" | "failed";

interface UpdateAllResponse {
  batchId: string | null;
  items: Array<{ id: string; outcome: Outcome; jobId?: string; code?: string }>;
}

/**
 * Explicit server-wide update action. The server builds every immutable plan;
 * this dialog only confirms the request and reports what was queued.
 */
export function UpdateAllButton({ serverId }: { serverId: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [result, setResult] = useState<UpdateAllResponse | null>(null);

  async function confirm() {
    setBusy(true);
    setErrorKey(null);
    setResult(null);

    try {
      const response = await fetch(`/api/servers/${encodeURIComponent(serverId)}/update-all`, {
        method: "POST",
      });
      if (!response.ok) {
        setErrorKey(await errorKeyFor(response, "serviceDetail.actions.error"));
        return;
      }

      const body = (await response.json()) as UpdateAllResponse;
      setResult(body);
      setOpen(false);
      router.refresh();
    } catch {
      setErrorKey("serviceDetail.actions.error");
    } finally {
      setBusy(false);
    }
  }

  const counts =
    result === null
      ? null
      : result.items.reduce<Record<Outcome, number>>(
          (accumulator, item) => {
            accumulator[item.outcome] += 1;
            return accumulator;
          },
          { created: 0, skipped: 0, unsupported: 0, failed: 0 },
        );

  return (
    <div className="space-y-3">
      <Button onClick={() => setOpen(true)} type="button">
        {t("serverDetail.services.updateAll")}
      </Button>

      {result !== null && counts !== null && (
        <Alert aria-live="polite">
          <AlertDescription className="space-y-2">
            <p>{t("serverDetail.services.updateAllQueued", { count: counts.created })}</p>
            <p className="flex flex-wrap gap-2 text-xs">
              {(Object.keys(counts) as Outcome[]).map((outcome) => (
                <span key={outcome}>
                  {t(`serviceDetail.bulk.outcome.${outcome}`)}: {counts[outcome]}
                </span>
              ))}
            </p>
            {result.batchId !== null ? (
              <Link
                className="text-sm underline underline-offset-4"
                href={`/jobs?batchId=${encodeURIComponent(result.batchId)}`}
              >
                {t("serviceDetail.apply.openBatch")}
              </Link>
            ) : (
              <p>{t("serviceDetail.bulk.noneQueued")}</p>
            )}
          </AlertDescription>
        </Alert>
      )}

      {errorKey !== null && (
        <Alert aria-live="polite" variant="destructive">
          <AlertDescription>{t(errorKey)}</AlertDescription>
        </Alert>
      )}

      <Dialog open={open} onOpenChange={(value) => (!busy ? setOpen(value) : undefined)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("serverDetail.services.updateAll")}</DialogTitle>
            <DialogDescription>{t("serverDetail.services.updateAllDescription")}</DialogDescription>
          </DialogHeader>
          <p className="text-muted-foreground text-sm">
            {t("serviceDetail.apply.risk.noRollback")}
          </p>
          <DialogFooter className="gap-2">
            <Button
              autoFocus
              disabled={busy}
              onClick={() => setOpen(false)}
              type="button"
              variant="outline"
            >
              {t("serverDetail.services.updateAllCancel")}
            </Button>
            <Button disabled={busy} onClick={confirm} type="button">
              {busy
                ? t("serverDetail.services.updateAllQueueing")
                : t("serverDetail.services.updateAllConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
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
