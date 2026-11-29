"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Service } from "@/lib/domain/service";
import type { ServiceState, ServiceStatus } from "@/lib/domain/types";
import { formatDateTime, shortDigest } from "@/lib/format";
import { t, type Locale } from "@/lib/i18n/config";

import { actionErrorKey } from "../servers/api-error";
import { ApplyConfirmDialog, type ApplyTarget } from "./ApplyConfirmDialog";

function stateVariant(state: ServiceState): "default" | "secondary" | "destructive" | "outline" {
  switch (state) {
    case "enabled":
      return "default";
    case "missing":
      return "destructive";
    case "ignored":
      return "secondary";
    default:
      return "outline";
  }
}

function statusVariant(status: ServiceStatus): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "ok":
      return "default";
    case "update_available":
      return "secondary";
    case "error":
      return "destructive";
    default:
      return "outline";
  }
}

function versionText(value: string | null): string {
  if (value === null || value === "") {
    return "—";
  }
  if (/^(?:.*@)?sha(?:256|512):/i.test(value)) {
    return shortDigest(value);
  }
  return value;
}

export interface ServiceTableProps {
  services: Service[];
  locale: Locale;
}

/**
 * Server services table with per-row links and bulk check/apply. Apply requires
 * every selected service to be enabled and non-container; the preview dialog
 * shows the commands and the no-rollback warning before anything is queued.
 */
export function ServiceTable({ services, locale }: ServiceTableProps) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkPending, setBulkPending] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [applyOpen, setApplyOpen] = useState(false);

  const selectedServices = useMemo(
    () => services.filter((service) => selected.has(service.id)),
    [services, selected],
  );
  const allSelected = services.length > 0 && selectedServices.length === services.length;
  const applyBlocked = selectedServices.some(
    (service) => service.type === "container" || service.state !== "enabled",
  );
  const applyTargets = useMemo<ApplyTarget[]>(
    () =>
      selectedServices.map((service) => ({
        id: service.id,
        name: service.name,
        type: service.type,
      })),
    [selectedServices],
  );

  function toggle(id: string, checked: boolean): void {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }

  async function checkSelected(): Promise<void> {
    setBulkError(null);
    setBulkPending(true);
    try {
      const response = await fetch("/api/services/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "check",
          ids: selectedServices.map((service) => service.id),
        }),
      });
      if (!response.ok) {
        setBulkError(await actionErrorKey(response, "services.bulk.error"));
        return;
      }
      const data = (await response.json()) as { batchId: string };
      router.push(`/jobs?batchId=${encodeURIComponent(data.batchId)}`);
      router.refresh();
    } catch {
      setBulkError("services.bulk.error");
    } finally {
      setBulkPending(false);
    }
  }

  return (
    <div className="space-y-3">
      {selectedServices.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2">
          <span className="text-sm font-medium">
            {t(locale, "services.bulk.selected", { count: selectedServices.length })}
          </span>
          <Button
            disabled={bulkPending}
            onClick={() => void checkSelected()}
            size="sm"
            type="button"
            variant="outline"
          >
            {bulkPending ? t(locale, "services.bulk.checking") : t(locale, "services.bulk.check")}
          </Button>
          <Button
            disabled={bulkPending || applyBlocked}
            onClick={() => setApplyOpen(true)}
            size="sm"
            title={applyBlocked ? t(locale, "services.bulk.applyBlocked") : undefined}
            type="button"
          >
            {t(locale, "services.bulk.apply")}
          </Button>
          <Button
            disabled={bulkPending}
            onClick={() => setSelected(new Set())}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t(locale, "services.bulk.clear")}
          </Button>
        </div>
      ) : null}

      {bulkError !== null ? (
        <p className="text-destructive text-sm" role="alert">
          {t(locale, bulkError)}
        </p>
      ) : null}

      <div className="rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox
                  aria-label={t(locale, "services.columns.select")}
                  checked={allSelected}
                  onCheckedChange={(checked) =>
                    setSelected(
                      checked === true ? new Set(services.map((service) => service.id)) : new Set(),
                    )
                  }
                />
              </TableHead>
              <TableHead>{t(locale, "services.columns.name")}</TableHead>
              <TableHead>{t(locale, "services.columns.type")}</TableHead>
              <TableHead>{t(locale, "services.columns.state")}</TableHead>
              <TableHead>{t(locale, "services.columns.status")}</TableHead>
              <TableHead>{t(locale, "services.columns.currentVersion")}</TableHead>
              <TableHead>{t(locale, "services.columns.availableVersion")}</TableHead>
              <TableHead>{t(locale, "services.columns.lastChecked")}</TableHead>
              <TableHead className="text-right">{t(locale, "services.columns.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {services.length === 0 ? (
              <TableRow>
                <TableCell className="text-muted-foreground py-8 text-center" colSpan={9}>
                  {t(locale, "services.empty")}
                </TableCell>
              </TableRow>
            ) : (
              services.map((service) => (
                <TableRow key={service.id}>
                  <TableCell>
                    <Checkbox
                      aria-label={t(locale, "services.columns.select")}
                      checked={selected.has(service.id)}
                      onCheckedChange={(checked) => toggle(service.id, checked === true)}
                    />
                  </TableCell>
                  <TableCell>
                    <Link
                      className="font-medium underline-offset-4 hover:underline"
                      href={`/services/${service.id}`}
                    >
                      {service.name}
                    </Link>
                    <p className="text-muted-foreground font-mono text-xs">{service.identifier}</p>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{t(locale, `services.type.${service.type}`)}</Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant={stateVariant(service.state)}>
                      {t(locale, `services.state.${service.state}`)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant={statusVariant(service.status)}>
                      {t(locale, `services.status.${service.status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground font-mono text-xs">
                    {versionText(service.currentVersion)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {service.updateAvailable ? (
                      <span className="text-primary font-medium">
                        {versionText(service.availableVersion)}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">
                        {versionText(service.availableVersion)}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {service.lastCheckedAt === null
                      ? t(locale, "services.neverChecked")
                      : formatDateTime(service.lastCheckedAt, locale)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Link
                      className={buttonVariants({ size: "sm", variant: "outline" })}
                      href={`/services/${service.id}`}
                    >
                      {t(locale, "services.open")}
                    </Link>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <ApplyConfirmDialog
        onOpenChange={setApplyOpen}
        onStarted={() => router.refresh()}
        open={applyOpen}
        targets={applyTargets}
      />
    </div>
  );
}
