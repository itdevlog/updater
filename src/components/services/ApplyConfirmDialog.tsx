"use client";

import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CommandPreview } from "@/lib/domain/command-plan";
import type { ServiceType } from "@/lib/domain/types";
import { formatDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { ApplyRiskView } from "@/lib/views/service-detail-state";
import { bulkSelectionSummary, groupPreviewByPhase } from "@/lib/views/service-detail-state";
import { buildBulkApplyRequest, type BulkOutcome } from "@/lib/views/service-selection";

export interface ApplyPreviewPayload {
  preview: CommandPreview[];
  commandPlanHash: string;
  serviceUpdatedAt: number;
  warnings: string[];
}

export interface ApplyConfirmItem {
  id: string;
  serviceName: string;
  serverName: string;
  type: ServiceType;
  eligible: boolean;
  reasonKey: string | null;
  lastSuccessfulCheckAt: number | null;
  risks: ApplyRiskView[];
  preview: ApplyPreviewPayload | null;
}

export interface ApplyOutcomeItem {
  id: string;
  outcome: BulkOutcome;
  jobId?: string;
  code?: string;
}

export interface ApplyQueuedResult {
  jobId?: string;
  batchId: string | null;
  requestedCount: number;
  items: ApplyOutcomeItem[];
  createdCount: number;
}

export interface ApplyConfirmDialogProps {
  open: boolean;
  items: ApplyConfirmItem[];
  timezone: string;
  pageIds?: string[];
  onOpenChange: (open: boolean) => void;
  onQueued: (result: ApplyQueuedResult) => void;
}

const PHASE_LABEL_KEYS = {
  preflight: "serviceDetail.apply.group.preflight",
  mutate: "serviceDetail.apply.group.mutate",
  postcheck: "serviceDetail.apply.group.postcheck",
} as const;

/**
 * Apply confirmation is the only place a single or bulk apply is enqueued. It
 * shows the exact preview phases and risks, separates eligible from ineligible
 * rows, and only ever reports that the job was queued.
 */
export function ApplyConfirmDialog({
  open,
  items,
  timezone,
  pageIds,
  onOpenChange,
  onQueued,
}: ApplyConfirmDialogProps) {
  const { t, locale } = useI18n();
  const [pending, setPending] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const eligible = items.filter((item) => item.eligible && item.preview !== null);
  const ineligible = items.filter((item) => !item.eligible || item.preview === null);
  const selection = bulkSelectionSummary(
    items.map((item) => item.id),
    pageIds ?? items.map((item) => item.id),
    items.length,
  );

  async function confirm() {
    setErrorKey(null);
    if (eligible.length === 0) {
      return;
    }

    setPending(true);
    try {
      if (items.length === 1 && eligible[0] !== undefined) {
        const response = await fetch(`/api/services/${eligible[0].id}/apply`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            serviceUpdatedAt: eligible[0].preview?.serviceUpdatedAt,
            commandPlanHash: eligible[0].preview?.commandPlanHash,
          }),
        });

        if (!response.ok) {
          setErrorKey(await errorKeyFor(response, "serviceDetail.apply.error"));
          return;
        }

        const body = (await response.json()) as { job?: { id?: string }; outcome?: string };
        const outcome: BulkOutcome = body.outcome === "created" ? "created" : "skipped";
        onQueued({
          jobId: body.job?.id,
          batchId: null,
          requestedCount: 1,
          items: [{ id: eligible[0].id, outcome, jobId: body.job?.id }],
          createdCount: outcome === "created" ? 1 : 0,
        });
        onOpenChange(false);
        return;
      }

      const request = buildBulkApplyRequest(items);
      const response = await fetch("/api/services/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });

      if (!response.ok) {
        setErrorKey(await errorKeyFor(response, "serviceDetail.apply.error"));
        return;
      }

      const body = (await response.json()) as {
        batchId: string | null;
        items: Array<{ id: string; outcome: BulkOutcome; jobId?: string; code?: string }>;
      };
      const created = body.items.filter((item) => item.outcome === "created");
      onQueued({
        jobId: created[0]?.jobId,
        batchId: body.batchId,
        requestedCount: request.ids.length,
        items: body.items,
        createdCount: created.length,
      });
      onOpenChange(false);
    } catch {
      setErrorKey("serviceDetail.apply.error");
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) {
          onOpenChange(next);
        }
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("serviceDetail.apply.title")}</DialogTitle>
          <DialogDescription>{t("serviceDetail.apply.description")}</DialogDescription>
        </DialogHeader>

        {items.length > 1 && (
          <div className="space-y-1 text-sm">
            <p>
              {t("serviceDetail.apply.selectionLimit", { count: selection.limit })} ·{" "}
              {selection.count}
            </p>
            {selection.includesOtherPages && (
              <p className="text-muted-foreground">
                {t("serviceDetail.apply.selectionOtherPages")}
              </p>
            )}
          </div>
        )}

        {eligible.length === 0 && (
          <Alert>
            <AlertDescription>{t("serviceDetail.apply.noneEligible")}</AlertDescription>
          </Alert>
        )}

        <div className="space-y-4">
          {eligible.map((item) => (
            <details
              className="space-y-2 rounded-xl border p-3"
              key={item.id}
              open={items.length === 1}
            >
              <summary className="cursor-pointer text-sm font-medium">
                {item.serviceName} · {item.serverName}
              </summary>
              <div className="space-y-1 text-xs">
                <p>
                  {t(`serverDetail.services.type.${item.type}`)} ·{" "}
                  {t("serviceDetail.apply.lastSuccessful")}:{" "}
                  {formatDateTime(item.lastSuccessfulCheckAt, locale, timezone)}
                </p>
              </div>

              {item.preview === null ? (
                <p className="text-muted-foreground text-sm">
                  {t("serviceDetail.apply.noPreview")}
                </p>
              ) : (
                <div className="space-y-3">
                  {groupPreviewByPhase(item.preview.preview).map((group) => (
                    <section className="space-y-1" key={group.phase}>
                      <h4 className="flex items-center gap-2 text-xs font-medium">
                        {t(PHASE_LABEL_KEYS[group.phase])}
                        {group.mutating && (
                          <Badge variant="secondary">{t("serviceDetail.apply.group.mutate")}</Badge>
                        )}
                      </h4>
                      <ul className="space-y-1">
                        {group.commands.map((command) => (
                          <li key={`${group.phase}:${command.command}`}>
                            <code className="bg-muted block overflow-x-auto rounded-md p-2 font-mono text-xs whitespace-pre-wrap">
                              {command.command}
                            </code>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ))}

                  {item.risks.length > 0 && (
                    <section className="space-y-1">
                      <h4 className="text-xs font-medium">{t("serviceDetail.apply.risk.title")}</h4>
                      <ul className="text-muted-foreground list-disc pl-5 text-xs">
                        {item.risks.map((risk) => (
                          <li key={risk.code}>{t(risk.labelKey)}</li>
                        ))}
                      </ul>
                    </section>
                  )}
                </div>
              )}
            </details>
          ))}
        </div>

        {ineligible.length > 0 && (
          <section className="space-y-2 rounded-xl border p-3">
            <h3 className="text-sm font-medium">{t("serviceDetail.apply.ineligibleTitle")}</h3>
            <ul className="space-y-1 text-sm">
              {ineligible.map((item) => (
                <li key={item.id}>
                  <span className="font-medium">
                    {item.serviceName} · {item.serverName}
                  </span>
                  <span className="text-muted-foreground block text-xs">
                    {item.reasonKey === null
                      ? t("serviceDetail.apply.ineligible")
                      : t(item.reasonKey)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {errorKey !== null && (
          <Alert aria-live="polite" variant="destructive">
            <AlertDescription>{t(errorKey)}</AlertDescription>
          </Alert>
        )}

        <DialogFooter className="gap-2">
          <Button
            autoFocus
            disabled={pending}
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("serviceDetail.apply.cancel")}
          </Button>
          <Button disabled={pending || eligible.length === 0} onClick={confirm} type="button">
            {pending ? t("serviceDetail.apply.confirming") : t("serviceDetail.apply.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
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
