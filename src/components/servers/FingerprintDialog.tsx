"use client";

import { useState } from "react";
import { CopyIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/lib/i18n/client";

export interface FingerprintDialogProps {
  open: boolean;
  fingerprint: string | null;
  previousFingerprint: string | null;
  verified: boolean;
  pending: boolean;
  mismatch: boolean;
  errorKey: string | null;
  onOpenChange: (open: boolean) => void;
  onVerifiedChange: (checked: boolean) => void;
  onConfirm: () => void;
  onReprobe: () => void;
}

export function FingerprintDialog({
  open,
  fingerprint,
  previousFingerprint,
  verified,
  pending,
  mismatch,
  errorKey,
  onOpenChange,
  onVerifiedChange,
  onConfirm,
  onReprobe,
}: FingerprintDialogProps) {
  const { t } = useI18n();
  const [copyResult, setCopyResult] = useState<{
    fingerprint: string | null;
    status: "idle" | "copied" | "error";
  }>({ fingerprint: null, status: "idle" });
  const copyState = copyResult.fingerprint === fingerprint ? copyResult.status : "idle";

  const rotation = previousFingerprint !== null && previousFingerprint !== fingerprint;

  async function copyFingerprint() {
    if (fingerprint === null) {
      return;
    }

    try {
      await navigator.clipboard.writeText(fingerprint);
      setCopyResult({ fingerprint, status: "copied" });
    } catch {
      setCopyResult({ fingerprint, status: "error" });
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("servers.fingerprint.title")}</DialogTitle>
          <DialogDescription>{t("servers.fingerprint.description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <p className="text-sm font-medium">{t("servers.fingerprint.label")}</p>
            <code className="bg-muted block max-h-48 overflow-auto rounded-lg p-3 font-mono text-xs break-all whitespace-pre-wrap">
              {fingerprint ?? ""}
            </code>
            <Button
              autoFocus
              disabled={fingerprint === null}
              onClick={copyFingerprint}
              size="sm"
              type="button"
              variant="outline"
            >
              <CopyIcon aria-hidden="true" />
              {t("servers.fingerprint.copy")}
            </Button>
            <p aria-live="polite" className="text-muted-foreground min-h-5 text-xs">
              {copyState === "copied"
                ? t("servers.fingerprint.copied")
                : copyState === "error"
                  ? t("servers.fingerprint.copyFailed")
                  : ""}
            </p>
          </div>

          <div className="space-y-2">
            <p className="text-sm font-medium">{t("servers.fingerprint.previous")}</p>
            <code className="bg-muted block max-h-32 overflow-auto rounded-lg p-3 font-mono text-xs break-all whitespace-pre-wrap">
              {previousFingerprint ?? t("servers.fingerprint.currentMissing")}
            </code>
          </div>

          {rotation && (
            <Alert>
              <AlertDescription>{t("servers.fingerprint.rotationNote")}</AlertDescription>
            </Alert>
          )}

          {mismatch && (
            <Alert variant="destructive">
              <AlertTitle>{t("servers.fingerprint.mismatchTitle")}</AlertTitle>
              <AlertDescription>{t("servers.fingerprint.mismatchDescription")}</AlertDescription>
            </Alert>
          )}

          {errorKey !== null && !mismatch && (
            <Alert variant="destructive">
              <AlertDescription>{t(errorKey)}</AlertDescription>
            </Alert>
          )}

          <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3">
            <Checkbox
              aria-describedby="fingerprint-verify-description"
              checked={verified}
              disabled={pending || mismatch}
              onCheckedChange={(checked) => onVerifiedChange(checked)}
            />
            <span className="text-sm" id="fingerprint-verify-description">
              {t("servers.fingerprint.verify")}
            </span>
          </label>
        </div>

        <DialogFooter className="gap-2">
          <Button
            disabled={pending}
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("servers.fingerprint.close")}
          </Button>
          <Button disabled={pending} onClick={onReprobe} type="button" variant="outline">
            {t("servers.fingerprint.reprobe")}
          </Button>
          <Button
            disabled={pending || mismatch || !verified || fingerprint === null}
            onClick={onConfirm}
            type="button"
          >
            {pending ? t("servers.fingerprint.confirming") : t("servers.fingerprint.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
