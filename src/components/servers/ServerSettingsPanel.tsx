"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { KeyRound, Pencil, Trash2 } from "lucide-react";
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
import { authMethodLabelKey } from "@/lib/servers/auth-form";
import type { KeyFileDto, ServerDto } from "@/lib/servers/types";
import type { HostKeyView } from "@/lib/views/server-detail-state";
import { ServerFormDialog } from "./ServerFormDialog";

export interface ServerSettingsPanelProps {
  server: ServerDto;
  keys: KeyFileDto[];
  hostKey: HostKeyView;
}

/**
 * Settings tab. Editing, host-key rotation and deletion all go through the
 * existing confirmed-fingerprint contract; nothing here bypasses TOFU.
 */
export function ServerSettingsPanel({ server, keys, hostKey }: ServerSettingsPanelProps) {
  const { t } = useI18n();
  const router = useRouter();
  const [savedServer, setSavedServer] = useState<ServerDto | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Prefer an optimistic saved row until the refreshed server prop is newer.
  const visibleServer =
    savedServer !== null && savedServer.updatedAt >= server.updatedAt ? savedServer : server;

  async function deleteServer(): Promise<void> {
    setDeleting(true);
    setDeleteError(null);

    try {
      const response = await fetch(`/api/servers/${server.id}`, { method: "DELETE" });

      if (!response.ok && response.status !== 404) {
        const code = await readErrorCode(response);
        setDeleteError(code === undefined ? "servers.delete.error" : `errors.${code}`);
        return;
      }

      setDeleteOpen(false);
      router.push("/servers");
      router.refresh();
    } catch {
      setDeleteError("servers.delete.error");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-xl border p-4">
        <div className="space-y-1">
          <h2 className="text-sm font-medium">{t("serverDetail.settings.editTitle")}</h2>
          <p className="text-muted-foreground text-sm">
            {t("serverDetail.settings.editDescription")}
          </p>
        </div>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground text-xs">{t("serverDetail.settings.name")}</dt>
            <dd>{visibleServer.name}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">{t("serverDetail.settings.host")}</dt>
            <dd className="font-mono text-xs">
              {visibleServer.username}@{visibleServer.host}:{visibleServer.port}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">{t("servers.form.authMethod")}</dt>
            <dd>{t(authMethodLabelKey(visibleServer.authMethod))}</dd>
          </div>
          {visibleServer.authMethod === "key" ? (
            <div>
              <dt className="text-muted-foreground text-xs">
                {t("serverDetail.settings.keyFile")}
              </dt>
              <dd className="font-mono text-xs">{visibleServer.keyFile ?? "—"}</dd>
            </div>
          ) : (
            <div>
              <dt className="text-muted-foreground text-xs">{t("servers.form.password")}</dt>
              <dd>{visibleServer.hasPassword ? t("servers.form.passwordStored") : "—"}</dd>
            </div>
          )}
          <div>
            <dt className="text-muted-foreground text-xs">{t("serverDetail.settings.tags")}</dt>
            <dd>{visibleServer.tags.length === 0 ? "—" : visibleServer.tags.join(", ")}</dd>
          </div>
        </dl>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setFormOpen(true)} type="button" variant="outline">
            <Pencil aria-hidden="true" />
            {t("serverDetail.settings.edit")}
          </Button>
          <Button onClick={() => setFormOpen(true)} type="button" variant="outline">
            <KeyRound aria-hidden="true" />
            {t("serverDetail.settings.rotate")}
          </Button>
        </div>
        {keys.length === 0 && (
          <p className="text-muted-foreground text-xs">{t("servers.form.noKeys")}</p>
        )}
      </section>

      <section className="space-y-3 rounded-xl border p-4">
        <div className="space-y-1">
          <h2 className="text-sm font-medium">{t("serverDetail.settings.fingerprintTitle")}</h2>
          <p className="text-muted-foreground text-sm">
            {t("serverDetail.settings.fingerprintDescription")}
          </p>
        </div>
        <code className="bg-muted block max-h-40 overflow-auto rounded-lg p-3 font-mono text-xs break-all whitespace-pre-wrap">
          {visibleServer.hostKeyFingerprint ?? t("servers.fingerprint.currentMissing")}
        </code>
        <p className="text-muted-foreground text-xs">
          {hostKey.state === "mismatch"
            ? t("serverDetail.settings.rotationBlocked")
            : t("serverDetail.settings.rotationHint")}
        </p>
        <Alert>
          <AlertDescription>{t("servers.form.rotateHint")}</AlertDescription>
        </Alert>
      </section>

      <section className="border-destructive/40 space-y-3 rounded-xl border p-4">
        <div className="space-y-1">
          <h2 className="text-sm font-medium">{t("serverDetail.settings.deleteTitle")}</h2>
          <p className="text-muted-foreground text-sm">
            {t("serverDetail.settings.deleteDescription", { name: visibleServer.name })}
          </p>
        </div>
        <Button onClick={() => setDeleteOpen(true)} type="button" variant="destructive">
          <Trash2 aria-hidden="true" />
          {t("serverDetail.settings.delete")}
        </Button>
      </section>

      {formOpen && (
        <ServerFormDialog
          keys={keys}
          onOpenChange={setFormOpen}
          onSaved={(saved) => {
            setSavedServer(saved);
            setFormOpen(false);
            router.refresh();
          }}
          onServerChange={setSavedServer}
          open={formOpen}
          scanNetworks={[]}
          server={visibleServer}
        />
      )}

      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setDeleteOpen(false);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("servers.delete.title")}</DialogTitle>
            <DialogDescription>
              {t("servers.delete.description", { name: visibleServer.name })}
            </DialogDescription>
          </DialogHeader>

          {deleteError !== null && (
            <Alert variant="destructive">
              <AlertDescription>{t(deleteError)}</AlertDescription>
            </Alert>
          )}

          <DialogFooter className="gap-2">
            <Button
              disabled={deleting}
              onClick={() => setDeleteOpen(false)}
              type="button"
              variant="outline"
            >
              {t("servers.delete.cancel")}
            </Button>
            <Button disabled={deleting} onClick={deleteServer} type="button" variant="destructive">
              {deleting ? t("servers.delete.pending") : t("servers.delete.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

async function readErrorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { error?: { code?: string } };
    return typeof body.error?.code === "string" ? body.error.code : undefined;
  } catch {
    return undefined;
  }
}
