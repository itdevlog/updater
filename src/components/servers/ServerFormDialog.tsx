"use client";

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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/lib/i18n/client";
import type { KeyFileDto, ServerDto } from "@/lib/servers/types";
import { serverAfterPatchConfirm } from "@/lib/servers/ui-state";
import { FingerprintDialog } from "./FingerprintDialog";

export interface ServerFormDialogProps {
  open: boolean;
  server: ServerDto | null;
  keys: KeyFileDto[];
  onOpenChange: (open: boolean) => void;
  onSaved: (server: ServerDto) => void;
  onServerChange: (server: ServerDto) => void;
}

type PendingState = "idle" | "probe" | "save";

interface ApiErrorBody {
  error?: { code?: string };
}

export function ServerFormDialog({
  open,
  server,
  keys,
  onOpenChange,
  onSaved,
  onServerChange,
}: ServerFormDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState(server?.name ?? "");
  const [host, setHost] = useState(server?.host ?? "");
  const [portText, setPortText] = useState(String(server?.port ?? 22));
  const [username, setUsername] = useState(server?.username ?? "");
  const [keyFile, setKeyFile] = useState(server?.keyFile ?? keys[0]?.name ?? "");
  const [tagsText, setTagsText] = useState(server?.tags.join(", ") ?? "");
  const [pending, setPending] = useState<PendingState>("idle");
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [fingerprintOpen, setFingerprintOpen] = useState(false);
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [previousFingerprint, setPreviousFingerprint] = useState<string | null>(
    server?.hostKeyFingerprint ?? null,
  );
  const [verified, setVerified] = useState(false);
  const [mismatch, setMismatch] = useState(false);

  const port = Number(portText);
  const identityChanged = server !== null && (host.trim() !== server.host || port !== server.port);
  const keyOptions = uniqueKeyNames(keys, server?.keyFile);

  function validate(): boolean {
    if (name.trim().length === 0 || host.trim().length === 0 || username.trim().length === 0) {
      setErrorKey("servers.form.required");
      return false;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      setErrorKey("servers.form.invalidPort");
      return false;
    }
    if (keyFile.length === 0) {
      setErrorKey("servers.form.noKeys");
      return false;
    }

    return true;
  }

  function formPayload() {
    return {
      name: name.trim(),
      host: host.trim(),
      port,
      username: username.trim(),
      keyFile,
      tags: tagsText
        .split(",")
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0),
    };
  }

  async function probe() {
    setErrorKey(null);
    setMismatch(false);
    setVerified(false);
    if (!validate()) {
      return;
    }

    setPending("probe");
    try {
      const useGenericProbe = server === null || identityChanged;
      const path = useGenericProbe ? "/api/servers/probe" : `/api/servers/${server.id}/probe`;
      const response = await fetch(path, {
        method: "POST",
        headers: useGenericProbe ? { "Content-Type": "application/json" } : undefined,
        body: useGenericProbe
          ? JSON.stringify({ host: host.trim(), port, username: username.trim() })
          : undefined,
      });

      if (!response.ok) {
        const code = await readErrorCode(response);
        setErrorKey(code === undefined ? "servers.form.probeError" : `errors.${code}`);
        return;
      }

      const data = (await response.json()) as {
        fingerprint: string;
        currentFingerprint?: string | null;
      };
      setFingerprint(data.fingerprint);
      setPreviousFingerprint(server?.hostKeyFingerprint ?? data.currentFingerprint ?? null);
      setVerified(false);
      setMismatch(false);
      setFingerprintOpen(true);
    } catch {
      setErrorKey("servers.form.probeError");
    } finally {
      setPending("idle");
    }
  }

  function closeFingerprint() {
    setFingerprintOpen(false);
    setFingerprint(null);
    setVerified(false);
    setMismatch(false);
    setErrorKey(null);
  }

  function complete(saved: ServerDto) {
    closeFingerprint();
    onSaved(saved);
    onOpenChange(false);
  }

  async function saveDirect() {
    if (server === null) {
      setErrorKey("servers.form.hostKeyRequired");
      return;
    }
    if (identityChanged) {
      setErrorKey("servers.form.hostKeyRequired");
      return;
    }
    if (!validate()) {
      return;
    }

    setPending("save");
    setErrorKey(null);
    try {
      const response = await fetch(`/api/servers/${server.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formPayload()),
      });

      if (!response.ok) {
        setErrorKey(await fallbackErrorKey(response, "servers.form.error"));
        return;
      }

      const data = (await response.json()) as { server: ServerDto };
      complete(data.server);
    } catch {
      setErrorKey("servers.form.error");
    } finally {
      setPending("idle");
    }
  }

  async function confirmAndSave() {
    if (mismatch) {
      return;
    }
    if (fingerprint === null || !verified) {
      setErrorKey("servers.form.hostKeyRequired");
      return;
    }
    if (!validate()) {
      return;
    }

    setPending("save");
    setErrorKey(null);
    try {
      if (server === null) {
        const response = await fetch("/api/servers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...formPayload(),
            hostKeyFingerprint: fingerprint,
          }),
        });

        if (!response.ok) {
          await handleSaveFailure(response);
          return;
        }

        const data = (await response.json()) as { server: ServerDto };
        complete(data.server);
        return;
      }

      const patchResponse = await fetch(`/api/servers/${server.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formPayload()),
      });

      if (!patchResponse.ok) {
        setErrorKey(await fallbackErrorKey(patchResponse, "servers.form.error"));
        return;
      }

      const patched = ((await patchResponse.json()) as { server: ServerDto }).server;

      // The identity PATCH is already committed. Reflect it immediately so a
      // failed confirm can never leave the old confirmed row visible.
      onServerChange(serverAfterPatchConfirm({ patched, confirm: "pending" }));

      const shouldConfirm = identityChanged || server.hostKeyFingerprint !== fingerprint;

      if (!shouldConfirm) {
        complete(patched);
        return;
      }

      const confirmResponse = await fetch(`/api/servers/${server.id}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hostKeyFingerprint: fingerprint }),
      });

      if (!confirmResponse.ok) {
        onServerChange(serverAfterPatchConfirm({ patched, confirm: "failed" }));
        await handleSaveFailure(confirmResponse);
        return;
      }

      const confirmed = ((await confirmResponse.json()) as { server: ServerDto }).server;
      complete(serverAfterPatchConfirm({ patched, confirm: "confirmed", confirmed }));
    } catch {
      setErrorKey("servers.form.error");
    } finally {
      setPending("idle");
    }
  }

  async function handleSaveFailure(response: Response) {
    const code = await readErrorCode(response);

    if (code === "HOST_KEY_MISMATCH") {
      setMismatch(true);
      setVerified(false);
      setErrorKey(null);
      return;
    }

    setErrorKey(code === undefined ? "servers.form.error" : `errors.${code}`);
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {server === null ? t("servers.dialog.addTitle") : t("servers.dialog.editTitle")}
            </DialogTitle>
            <DialogDescription>{t("servers.dialog.description")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="server-name">{t("servers.form.name")}</Label>
              <Input
                autoFocus
                disabled={pending !== "idle"}
                id="server-name"
                maxLength={100}
                onChange={(event) => setName(event.target.value)}
                required
                value={name}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
              <div className="space-y-2">
                <Label htmlFor="server-host">{t("servers.form.host")}</Label>
                <Input
                  autoComplete="off"
                  disabled={pending !== "idle"}
                  id="server-host"
                  onChange={(event) => setHost(event.target.value)}
                  required
                  spellCheck={false}
                  value={host}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="server-port">{t("servers.form.port")}</Label>
                <Input
                  disabled={pending !== "idle"}
                  id="server-port"
                  inputMode="numeric"
                  max={65_535}
                  min={1}
                  onChange={(event) => setPortText(event.target.value)}
                  required
                  type="number"
                  value={portText}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="server-username">{t("servers.form.username")}</Label>
              <Input
                autoComplete="username"
                disabled={pending !== "idle"}
                id="server-username"
                onChange={(event) => setUsername(event.target.value)}
                required
                spellCheck={false}
                value={username}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="server-key">{t("servers.form.keyFile")}</Label>
              <select
                className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3 disabled:opacity-50"
                disabled={pending !== "idle" || keyOptions.length === 0}
                id="server-key"
                onChange={(event) => setKeyFile(event.target.value)}
                required
                value={keyFile}
              >
                {keyOptions.length === 0 && (
                  <option value="">{t("servers.form.keyFilePlaceholder")}</option>
                )}
                {keyOptions.map((key) => (
                  <option key={key} value={key}>
                    {key}
                  </option>
                ))}
              </select>
              {keyOptions.length === 0 && (
                <p className="text-muted-foreground text-xs">{t("servers.form.noKeys")}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="server-tags">{t("servers.form.tags")}</Label>
              <Input
                disabled={pending !== "idle"}
                id="server-tags"
                onChange={(event) => setTagsText(event.target.value)}
                placeholder={t("servers.form.tagsHint")}
                value={tagsText}
              />
            </div>

            {server !== null && identityChanged && (
              <Alert>
                <AlertDescription>{t("servers.form.identityHint")}</AlertDescription>
              </Alert>
            )}

            {server !== null && !identityChanged && (
              <p className="text-muted-foreground text-xs">{t("servers.form.rotateHint")}</p>
            )}

            {errorKey !== null && (
              <Alert variant="destructive">
                <AlertDescription>{t(errorKey)}</AlertDescription>
              </Alert>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button
              disabled={pending !== "idle"}
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              {t("servers.form.cancel")}
            </Button>
            {server !== null && !identityChanged && (
              <Button
                disabled={pending !== "idle" || keyOptions.length === 0}
                onClick={saveDirect}
                type="button"
                variant="secondary"
              >
                {pending === "save" ? t("servers.form.saving") : t("servers.form.save")}
              </Button>
            )}
            <Button
              disabled={pending !== "idle" || keyOptions.length === 0}
              onClick={probe}
              type="button"
            >
              {pending === "probe" ? t("servers.form.probing") : t("servers.form.probe")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <FingerprintDialog
        errorKey={errorKey}
        fingerprint={fingerprint}
        mismatch={mismatch}
        onConfirm={confirmAndSave}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            closeFingerprint();
          }
        }}
        onReprobe={probe}
        onVerifiedChange={setVerified}
        open={fingerprintOpen}
        pending={pending === "save"}
        previousFingerprint={previousFingerprint}
        verified={verified}
      />
    </>
  );
}

function uniqueKeyNames(keys: KeyFileDto[], current: string | undefined): string[] {
  const names = keys.map((key) => key.name);

  if (current !== undefined && current.length > 0 && !names.includes(current)) {
    names.push(current);
  }

  return names;
}

async function readErrorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as ApiErrorBody;
    return typeof body.error?.code === "string" ? body.error.code : undefined;
  } catch {
    return undefined;
  }
}

async function fallbackErrorKey(response: Response, fallback: string): Promise<string> {
  const code = await readErrorCode(response);

  return code === undefined ? fallback : `errors.${code}`;
}
