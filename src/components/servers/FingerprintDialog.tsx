"use client";

import { ShieldAlert } from "lucide-react";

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

export interface FingerprintDialogProps {
  open: boolean;
  fingerprint: string;
  pending?: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

/**
 * Trust-on-first-use confirmation. The fingerprint is displayed verbatim and
 * the caller persists it only after the administrator explicitly accepts it.
 */
export function FingerprintDialog({
  open,
  fingerprint,
  pending = false,
  onOpenChange,
  onConfirm,
}: FingerprintDialogProps) {
  const { t } = useI18n();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("servers.fingerprint.title")}</DialogTitle>
          <DialogDescription>{t("servers.fingerprint.description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <p className="text-muted-foreground text-xs font-medium uppercase">
            {t("servers.fingerprint.value")}
          </p>
          <code className="bg-muted block rounded-lg px-3 py-2 font-mono text-xs break-all">
            {fingerprint}
          </code>
        </div>

        <Alert variant="destructive">
          <ShieldAlert aria-hidden="true" />
          <AlertDescription>{t("servers.fingerprint.warning")}</AlertDescription>
        </Alert>

        <DialogFooter>
          <Button
            disabled={pending}
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("common.cancel")}
          </Button>
          <Button disabled={pending || fingerprint === ""} onClick={onConfirm} type="button">
            {pending ? t("servers.form.saving") : t("servers.fingerprint.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
