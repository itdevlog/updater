"use client";

import { Pencil, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ServerRow } from "@/lib/db/schema";
import { formatDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";

import { apiErrorKey } from "./api-error";
import { ServerFormDialog } from "./ServerFormDialog";

function DetailField({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm break-words">{value}</dd>
    </div>
  );
}

export interface ServerSettingsProps {
  server: ServerRow;
}

/** Connection settings, host key fingerprint and confirmed server deletion. */
export function ServerSettings({ server }: ServerSettingsProps) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const os = [server.osName, server.osVersion].filter(Boolean).join(" ");

  async function handleDelete(): Promise<void> {
    setDeleteError(null);
    setDeletePending(true);
    try {
      const response = await fetch(`/api/servers/${server.id}`, { method: "DELETE" });
      if (!response.ok) {
        setDeleteError(await apiErrorKey(response, "servers.delete.error"));
        return;
      }

      setDeleteOpen(false);
      router.push("/servers");
      router.refresh();
    } catch {
      setDeleteError(t("servers.delete.error"));
    } finally {
      setDeletePending(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">{t("servers.detail.settings.description")}</p>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("servers.detail.settings.connection")}</CardTitle>
            <CardAction>
              <Button onClick={() => setEditOpen(true)} size="sm" type="button" variant="outline">
                <Pencil aria-hidden="true" />
                {t("common.edit")}
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-4 sm:grid-cols-2">
              <DetailField label={t("servers.form.name")} value={server.name} />
              <DetailField
                label={t("servers.form.host")}
                value={
                  <span className="font-mono text-xs">
                    {server.host}:{server.port}
                  </span>
                }
              />
              <DetailField label={t("servers.form.username")} value={server.username} />
              <DetailField
                label={t("servers.form.keyFile")}
                value={<span className="font-mono text-xs">{server.keyFile}</span>}
              />
              <DetailField label={t("servers.detail.os")} value={os === "" ? "—" : os} />
              <DetailField
                label={t("servers.detail.settings.created")}
                value={formatDateTime(server.createdAt, locale)}
              />
              <DetailField
                label={t("servers.detail.settings.updated")}
                value={formatDateTime(server.updatedAt, locale)}
              />
              <DetailField
                label={t("servers.form.tags")}
                value={
                  server.tags.length === 0 ? (
                    "—"
                  ) : (
                    <span className="flex flex-wrap gap-1">
                      {server.tags.map((tag) => (
                        <Badge key={tag} variant="secondary">
                          {tag}
                        </Badge>
                      ))}
                    </span>
                  )
                }
              />
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("servers.detail.settings.fingerprint")}</CardTitle>
          </CardHeader>
          <CardContent>
            {server.hostKeyFingerprint === null ? (
              <p className="text-destructive text-sm" role="status">
                {t("servers.detail.settings.fingerprintMissing")}
              </p>
            ) : (
              <code className="bg-muted block rounded-lg px-3 py-2 font-mono text-xs break-all">
                {server.hostKeyFingerprint}
              </code>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("servers.delete.title")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-muted-foreground text-sm">
            {t("servers.delete.description", { name: server.name })}
          </p>
          <Button
            className="shrink-0"
            onClick={() => {
              setDeleteError(null);
              setDeleteOpen(true);
            }}
            type="button"
            variant="destructive"
          >
            <Trash2 aria-hidden="true" />
            {t("servers.delete.confirm")}
          </Button>
        </CardContent>
      </Card>

      <ServerFormDialog
        onOpenChange={setEditOpen}
        onSaved={() => router.refresh()}
        open={editOpen}
        server={server}
      />

      <Dialog onOpenChange={setDeleteOpen} open={deleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("servers.delete.title")}</DialogTitle>
            <DialogDescription>
              {t("servers.delete.description", { name: server.name })}
            </DialogDescription>
          </DialogHeader>

          {deleteError !== null ? (
            <p className="text-destructive text-sm" role="alert">
              {t(deleteError)}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              disabled={deletePending}
              onClick={() => setDeleteOpen(false)}
              type="button"
              variant="outline"
            >
              {t("common.cancel")}
            </Button>
            <Button
              disabled={deletePending}
              onClick={() => void handleDelete()}
              type="button"
              variant="destructive"
            >
              {deletePending ? t("servers.delete.pending") : t("servers.delete.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
