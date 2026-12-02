"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { CommandPlan, CommandPreview } from "@/lib/domain/command-plan";
import { useI18n } from "@/lib/i18n/client";

interface PreviewResponse {
  preview: CommandPreview[];
  commandPlan: CommandPlan;
  commandPlanHash: string;
}

interface QueueResponse {
  outcome: "created" | "duplicate";
  job: { id: string };
}

/**
 * Reachable APT check/preview/apply controls for the server Packages tab.
 * Apply is only enabled after an explicit preview, and the UI only ever says
 * that a job was queued.
 */
export function AptActions({ serverId }: { serverId: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const [busy, setBusy] = useState<"check" | "preview" | "apply" | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [job, setJob] = useState<{ id: string; duplicate: boolean } | null>(null);

  async function check() {
    setBusy("check");
    setErrorKey(null);
    setJob(null);

    try {
      const response = await fetch(`/api/servers/${encodeURIComponent(serverId)}/apt/check`, {
        method: "POST",
      });
      if (!response.ok) {
        setErrorKey(await errorKeyFor(response, "serverDetail.packages.actions.error"));
        return;
      }

      const body = (await response.json()) as QueueResponse;
      setJob({ id: body.job.id, duplicate: body.outcome === "duplicate" });
      router.refresh();
    } catch {
      setErrorKey("serverDetail.packages.actions.error");
    } finally {
      setBusy(null);
    }
  }

  async function loadPreview() {
    setBusy("preview");
    setErrorKey(null);
    setJob(null);
    setConfirmed(false);

    try {
      const response = await fetch(`/api/servers/${encodeURIComponent(serverId)}/apt/preview`, {
        cache: "no-store",
      });
      if (!response.ok) {
        setErrorKey(await errorKeyFor(response, "serverDetail.packages.actions.error"));
        return;
      }

      setPreview((await response.json()) as PreviewResponse);
    } catch {
      setErrorKey("serverDetail.packages.actions.error");
    } finally {
      setBusy(null);
    }
  }

  async function apply() {
    if (preview === null || !confirmed) {
      return;
    }

    setBusy("apply");
    setErrorKey(null);
    setJob(null);

    try {
      const response = await fetch(`/api/servers/${encodeURIComponent(serverId)}/apt/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commandPlanHash: preview.commandPlanHash }),
      });
      if (!response.ok) {
        setErrorKey(await errorKeyFor(response, "serverDetail.packages.actions.error"));
        return;
      }

      const body = (await response.json()) as QueueResponse;
      setJob({ id: body.job.id, duplicate: body.outcome === "duplicate" });
      setPreview(null);
      setConfirmed(false);
      router.refresh();
    } catch {
      setErrorKey("serverDetail.packages.actions.error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="space-y-3 rounded-xl border p-4">
      <h3 className="text-sm font-medium">{t("serverDetail.packages.actions.title")}</h3>
      <p className="text-muted-foreground text-sm">
        {t("serverDetail.packages.actions.description")}
      </p>

      <div className="flex flex-wrap gap-2">
        <Button disabled={busy !== null} onClick={check} type="button" variant="outline">
          {busy === "check"
            ? t("serverDetail.packages.actions.checking")
            : t("serverDetail.packages.actions.check")}
        </Button>
        <Button disabled={busy !== null} onClick={loadPreview} type="button" variant="outline">
          {busy === "preview"
            ? t("serverDetail.packages.actions.previewing")
            : t("serverDetail.packages.actions.preview")}
        </Button>
        <Button
          disabled={busy !== null || preview === null || !confirmed}
          onClick={apply}
          type="button"
        >
          {busy === "apply"
            ? t("serverDetail.packages.actions.applying")
            : t("serverDetail.packages.actions.apply")}
        </Button>
      </div>

      {preview !== null && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">{t("serverDetail.packages.actions.plan")}</h4>
          <ol className="bg-muted/40 space-y-1 rounded-lg border p-3 font-mono text-xs">
            {preview.commandPlan.steps.map((step, index) => (
              <li key={`${step.labelKey}-${index}`} className="break-all whitespace-pre-wrap">
                <span className="text-muted-foreground">
                  {t(`serverDetail.packages.actions.phase.${step.phase}`)}{" "}
                </span>
                {step.command}
              </li>
            ))}
          </ol>
          <div className="flex items-start gap-2">
            <Checkbox
              aria-describedby="apt-apply-confirm-description"
              checked={confirmed}
              id="apt-apply-confirm"
              onCheckedChange={(value) => setConfirmed(value === true)}
            />
            <div className="space-y-1">
              <Label htmlFor="apt-apply-confirm">
                {t("serverDetail.packages.actions.confirm")}
              </Label>
              <p className="text-muted-foreground text-xs" id="apt-apply-confirm-description">
                {t("serverDetail.packages.actions.confirmHint")}
              </p>
            </div>
          </div>
        </div>
      )}

      {job !== null && (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>
              {job.duplicate
                ? t("serverDetail.packages.actions.duplicate")
                : t("serverDetail.packages.actions.queued")}
            </span>
            <Link
              className="underline underline-offset-4"
              href={`/jobs/${encodeURIComponent(job.id)}`}
            >
              {t("serviceDetail.actions.openJob")}
            </Link>
          </AlertDescription>
        </Alert>
      )}

      {errorKey !== null && (
        <Alert aria-live="polite" variant="destructive">
          <AlertDescription>{t(errorKey)}</AlertDescription>
        </Alert>
      )}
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
