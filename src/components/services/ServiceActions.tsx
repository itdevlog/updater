"use client";

import { EyeOff, Play, Power, RefreshCw, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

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
import { useI18n } from "@/lib/i18n/client";

import { actionErrorKey } from "../servers/api-error";
import { ApplyConfirmDialog, type ApplyTarget } from "./ApplyConfirmDialog";

type PendingAction = "check" | "delete" | "enable" | "disable" | "ignore";

function applyBlockReason(service: Service): string | null {
  if (service.type === "container") {
    return "services.actions.applyBlockedContainer";
  }
  if (service.state === "missing") {
    return "services.actions.applyBlockedMissing";
  }
  if (service.state !== "enabled") {
    return "services.actions.applyBlockedNotEnabled";
  }
  return null;
}

export interface ServiceActionsProps {
  service: Service;
}

/**
 * Check/apply/state/delete actions for one service. Apply is only possible for
 * enabled, non-container services; delete is only possible when the service is
 * not enabled. The preview dialog owns the confirmation step.
 */
export function ServiceActions({ service }: ServiceActionsProps) {
  const { t } = useI18n();
  const router = useRouter();
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [applyOpen, setApplyOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const blockedReason = applyBlockReason(service);
  const canDelete = service.state !== "enabled";
  const targets = useMemo<ApplyTarget[]>(
    () => [{ id: service.id, name: service.name, type: service.type }],
    [service.id, service.name, service.type],
  );

  async function run(
    action: PendingAction,
    endpoint: string,
    body?: unknown,
    method = "POST",
  ): Promise<void> {
    setErrorKey(null);
    setPending(action);
    try {
      const response = await fetch(`/api/services/${service.id}/${endpoint}`, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) {
        setErrorKey(await actionErrorKey(response, "services.actions.error"));
        return;
      }
      router.refresh();
    } catch {
      setErrorKey("services.actions.error");
    } finally {
      setPending(null);
    }
  }

  async function remove(): Promise<void> {
    setErrorKey(null);
    setPending("delete");
    try {
      const response = await fetch(`/api/services/${service.id}`, { method: "DELETE" });
      if (!response.ok) {
        setErrorKey(await actionErrorKey(response, "services.actions.deleteError"));
        return;
      }
      setDeleteOpen(false);
      router.push(`/servers/${encodeURIComponent(service.serverId)}?tab=services`);
      router.refresh();
    } catch {
      setErrorKey("services.actions.deleteError");
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={pending !== null}
          onClick={() => void run("check", "check")}
          type="button"
          variant="outline"
        >
          <RefreshCw aria-hidden="true" />
          {pending === "check" ? t("services.actions.checking") : t("services.actions.check")}
        </Button>

        <Button
          disabled={pending !== null || blockedReason !== null}
          onClick={() => setApplyOpen(true)}
          title={blockedReason === null ? undefined : t(blockedReason)}
          type="button"
        >
          <Play aria-hidden="true" />
          {t("services.actions.apply")}
        </Button>

        {service.state !== "enabled" ? (
          <Button
            disabled={pending !== null}
            onClick={() => void run("enable", "state", { state: "enabled" })}
            type="button"
            variant="outline"
          >
            <Power aria-hidden="true" />
            {pending === "enable" ? t("services.actions.enabling") : t("services.actions.enable")}
          </Button>
        ) : (
          <Button
            disabled={pending !== null}
            onClick={() => void run("disable", "state", { state: "disabled" })}
            type="button"
            variant="outline"
          >
            <Power aria-hidden="true" />
            {pending === "disable"
              ? t("services.actions.disabling")
              : t("services.actions.disable")}
          </Button>
        )}

        {service.state !== "ignored" ? (
          <Button
            disabled={pending !== null}
            onClick={() => void run("ignore", "state", { state: "ignored" })}
            type="button"
            variant="ghost"
          >
            <EyeOff aria-hidden="true" />
            {pending === "ignore" ? t("services.actions.ignoring") : t("services.actions.ignore")}
          </Button>
        ) : null}

        <Button
          disabled={pending !== null || !canDelete}
          onClick={() => {
            setErrorKey(null);
            setDeleteOpen(true);
          }}
          title={canDelete ? undefined : t("services.actions.deleteDisabled")}
          type="button"
          variant="destructive"
        >
          <Trash2 aria-hidden="true" />
          {t("services.actions.delete")}
        </Button>
      </div>

      {errorKey !== null ? (
        <p className="text-destructive text-sm" role="alert">
          {t(errorKey)}
        </p>
      ) : null}

      <ApplyConfirmDialog
        onOpenChange={setApplyOpen}
        onStarted={() => router.refresh()}
        open={applyOpen}
        targets={targets}
      />

      <Dialog onOpenChange={setDeleteOpen} open={deleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("services.actions.deleteTitle")}</DialogTitle>
            <DialogDescription>
              {t("services.actions.deleteDescription", { name: service.name })}
            </DialogDescription>
          </DialogHeader>

          {errorKey !== null ? (
            <p className="text-destructive text-sm" role="alert">
              {t(errorKey)}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              disabled={pending === "delete"}
              onClick={() => setDeleteOpen(false)}
              type="button"
              variant="outline"
            >
              {t("common.cancel")}
            </Button>
            <Button
              disabled={pending === "delete"}
              onClick={() => void remove()}
              type="button"
              variant="destructive"
            >
              {pending === "delete" ? t("services.actions.deleting") : t("services.actions.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
