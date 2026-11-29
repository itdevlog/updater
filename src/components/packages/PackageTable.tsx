"use client";

import { AlertTriangle, PackageSearch, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { PackageUpdateRow } from "@/lib/db/schema";
import { formatDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";

import { actionErrorKey } from "../servers/api-error";

type PackageAction = "check" | "apply";

export interface PackageTableProps {
  serverId: string;
  packages: PackageUpdateRow[];
  rebootRequired: boolean;
  /** Server-wide apt check timestamp, kept even when the update list is empty. */
  checkedAt: number | null;
}

/**
 * Apt update snapshot with the reboot banner and the check/apply job actions
 * from the package APIs.
 */
export function PackageTable({ serverId, packages, rebootRequired, checkedAt }: PackageTableProps) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [pending, setPending] = useState<PackageAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  const lastCheckedAt =
    checkedAt ?? (packages.length === 0 ? null : Math.max(...packages.map((row) => row.checkedAt)));

  async function run(action: PackageAction): Promise<void> {
    setError(null);
    setPending(action);
    try {
      const response = await fetch(`/api/servers/${serverId}/apt/${action}`, { method: "POST" });
      if (!response.ok) {
        setError(await actionErrorKey(response, "packages.action.error"));
        return;
      }
      router.refresh();
    } catch {
      setError(t("packages.action.error"));
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="space-y-4">
      {rebootRequired ? (
        <Alert>
          <AlertTriangle aria-hidden="true" />
          <AlertTitle>{t("packages.reboot.title")}</AlertTitle>
          <AlertDescription>{t("packages.reboot.description")}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-muted-foreground text-sm">
          {lastCheckedAt === null
            ? t("packages.neverChecked")
            : t("packages.lastChecked", { date: formatDateTime(lastCheckedAt, locale) })}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={pending !== null}
            onClick={() => void run("check")}
            type="button"
            variant="outline"
          >
            <PackageSearch aria-hidden="true" />
            {pending === "check" ? t("packages.checking") : t("packages.check")}
          </Button>
          <Button disabled={pending !== null} onClick={() => void run("apply")} type="button">
            <RefreshCw aria-hidden="true" />
            {pending === "apply" ? t("packages.applying") : t("packages.apply")}
          </Button>
        </div>
      </div>

      {error !== null ? (
        <p className="text-destructive text-sm" role="alert">
          {t(error)}
        </p>
      ) : null}

      <div className="rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("packages.columns.package")}</TableHead>
              <TableHead>{t("packages.columns.currentVersion")}</TableHead>
              <TableHead>{t("packages.columns.newVersion")}</TableHead>
              <TableHead>{t("packages.columns.security")}</TableHead>
              <TableHead>{t("packages.columns.checkedAt")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {packages.length === 0 ? (
              <TableRow>
                <TableCell className="text-muted-foreground py-8 text-center" colSpan={5}>
                  {t("packages.empty")}
                </TableCell>
              </TableRow>
            ) : (
              packages.map((row) => (
                <TableRow key={row.package}>
                  <TableCell className="font-medium">{row.package}</TableCell>
                  <TableCell className="text-muted-foreground font-mono text-xs">
                    {row.currentVersion === "" ? "—" : row.currentVersion}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{row.newVersion}</TableCell>
                  <TableCell>
                    {row.isSecurity ? (
                      <Badge variant="destructive">{t("packages.security")}</Badge>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatDateTime(row.checkedAt, locale)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
