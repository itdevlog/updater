"use client";

import { KeyRound, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Alert, AlertTitle } from "@/components/ui/alert";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ServerRow } from "@/lib/db/schema";
import { useI18n } from "@/lib/i18n/client";
import type { KeyFile } from "@/lib/ssh/types";

import { apiErrorKey } from "./api-error";
import { FingerprintDialog } from "./FingerprintDialog";

export interface ServerFormDialogProps {
  open: boolean;
  server?: ServerRow | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (server: ServerRow) => void;
}

interface FormValues {
  name: string;
  host: string;
  port: string;
  username: string;
  keyFile: string;
  tags: string;
}

const EMPTY_VALUES: FormValues = {
  name: "",
  host: "",
  port: "22",
  username: "root",
  keyFile: "",
  tags: "",
};

function valuesFor(server: ServerRow | null): FormValues {
  if (server === null) {
    return { ...EMPTY_VALUES };
  }

  return {
    name: server.name,
    host: server.host,
    port: String(server.port),
    username: server.username,
    keyFile: server.keyFile,
    tags: server.tags.join(", "),
  };
}

function parseTags(value: string): string[] {
  return value
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");
}

/**
 * Mounts a fresh form for every open so the fields always start from the
 * selected server (or empty defaults) without resetting state from an effect.
 */
export function ServerFormDialog({
  open,
  server = null,
  onOpenChange,
  onSaved,
}: ServerFormDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <ServerFormContent
          key={server?.id ?? "new"}
          onCancel={() => onOpenChange(false)}
          onSaved={onSaved}
          server={server}
        />
      ) : null}
    </Dialog>
  );
}

interface ServerFormContentProps {
  server: ServerRow | null;
  onCancel: () => void;
  onSaved: (server: ServerRow) => void;
}

function ServerFormContent({ server, onCancel, onSaved }: ServerFormContentProps) {
  const { t } = useI18n();
  const [values, setValues] = useState<FormValues>(() => valuesFor(server));
  const [keys, setKeys] = useState<KeyFile[] | null>(null);
  const [keysError, setKeysError] = useState(false);
  const [fingerprint, setFingerprint] = useState<string | null>(server?.hostKeyFingerprint ?? null);
  const [pendingFingerprint, setPendingFingerprint] = useState<string | null>(null);
  const [fingerprintOpen, setFingerprintOpen] = useState(false);
  const [probePending, setProbePending] = useState(false);
  const [savePending, setSavePending] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    async function loadKeys(): Promise<void> {
      try {
        const response = await fetch("/api/keys", { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`keys request failed with ${response.status}`);
        }
        const data = (await response.json()) as { keys: KeyFile[] };
        setKeys(data.keys);
        setValues((current) =>
          current.keyFile === "" && data.keys.length > 0
            ? { ...current, keyFile: data.keys[0].name }
            : current,
        );
      } catch {
        if (!controller.signal.aborted) {
          setKeysError(true);
          setKeys([]);
        }
      }
    }

    void loadKeys();

    return () => controller.abort();
  }, []);

  const setField = useCallback((field: keyof FormValues, value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
  }, []);

  /** Editing host/port invalidates the previously confirmed host key. */
  const setConnectionField = useCallback((field: "host" | "port", value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
    setFingerprint(null);
    setPendingFingerprint(null);
    setFingerprintOpen(false);
  }, []);

  function connectionPayload(): {
    host: string;
    port: number;
    username: string;
    keyFile: string;
  } | null {
    const host = values.host.trim();
    const username = values.username.trim();
    const port = Number(values.port);

    if (
      host === "" ||
      username === "" ||
      values.keyFile === "" ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      return null;
    }

    return { host, port, username, keyFile: values.keyFile };
  }

  function serverPayload(): {
    name: string;
    host: string;
    port: number;
    username: string;
    keyFile: string;
    tags: string[];
  } | null {
    const connection = connectionPayload();
    const name = values.name.trim();

    if (connection === null || name === "") {
      return null;
    }

    return { ...connection, name, tags: parseTags(values.tags) };
  }

  async function handleProbe(): Promise<void> {
    setErrorKey(null);
    const payload = connectionPayload();
    if (payload === null) {
      setErrorKey("servers.form.error.required");
      return;
    }

    setProbePending(true);
    try {
      const response = await fetch("/api/servers/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        setErrorKey(await apiErrorKey(response, "servers.form.error.probe"));
        return;
      }

      const data = (await response.json()) as { fingerprint: string };
      setPendingFingerprint(data.fingerprint);
      setFingerprintOpen(true);
    } catch {
      setErrorKey("servers.form.error.probe");
    } finally {
      setProbePending(false);
    }
  }

  async function handleSave(confirmedFingerprint: string): Promise<void> {
    setErrorKey(null);
    const payload = serverPayload();
    if (payload === null) {
      setErrorKey("servers.form.error.required");
      return;
    }

    setSavePending(true);
    try {
      if (server === null) {
        const response = await fetch("/api/servers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, hostKeyFingerprint: confirmedFingerprint }),
        });

        if (!response.ok) {
          setErrorKey(await apiErrorKey(response, "servers.form.error.generic"));
          return;
        }

        const data = (await response.json()) as { server: ServerRow };
        onSaved(data.server);
        onCancel();
        return;
      }

      const response = await fetch(`/api/servers/${server.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        setErrorKey(await apiErrorKey(response, "servers.form.error.generic"));
        return;
      }

      const data = (await response.json()) as {
        server: ServerRow;
        requiresFingerprint: boolean;
      };

      let saved = data.server;
      const requiresConfirm =
        data.requiresFingerprint ||
        confirmedFingerprint !== (data.server.hostKeyFingerprint ?? null);
      if (requiresConfirm) {
        const confirmResponse = await fetch(`/api/servers/${server.id}/confirm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hostKeyFingerprint: confirmedFingerprint }),
        });

        if (!confirmResponse.ok) {
          setErrorKey(await apiErrorKey(confirmResponse, "servers.form.error.generic"));
          return;
        }

        const confirmed = (await confirmResponse.json()) as { server: ServerRow };
        saved = confirmed.server;
      }

      onSaved(saved);
      onCancel();
    } catch {
      setErrorKey("servers.form.error.generic");
    } finally {
      setSavePending(false);
    }
  }

  function handleConfirmFingerprint(): void {
    if (pendingFingerprint === null) {
      return;
    }

    const confirmed = pendingFingerprint;
    setFingerprint(confirmed);
    setFingerprintOpen(false);
    setPendingFingerprint(null);
    void handleSave(confirmed);
  }

  const keysAvailable = keys !== null && keys.length > 0;
  const canSave =
    fingerprint !== null && values.keyFile !== "" && !savePending && !probePending && keys !== null;
  const busy = savePending || probePending;

  return (
    <>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {server === null ? t("servers.form.titleAdd") : t("servers.form.titleEdit")}
          </DialogTitle>
          <DialogDescription>{t("servers.form.description")}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <div className="grid gap-2">
            <Label htmlFor="server-name">{t("servers.form.name")}</Label>
            <Input
              disabled={busy}
              id="server-name"
              maxLength={100}
              onChange={(event) => setField("name", event.target.value)}
              required
              value={values.name}
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2 grid gap-2">
              <Label htmlFor="server-host">{t("servers.form.host")}</Label>
              <Input
                autoCapitalize="none"
                disabled={busy}
                id="server-host"
                onChange={(event) => setConnectionField("host", event.target.value)}
                required
                spellCheck={false}
                value={values.host}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="server-port">{t("servers.form.port")}</Label>
              <Input
                disabled={busy}
                id="server-port"
                max={65535}
                min={1}
                onChange={(event) => setConnectionField("port", event.target.value)}
                required
                type="number"
                value={values.port}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="server-username">{t("servers.form.username")}</Label>
              <Input
                autoCapitalize="none"
                disabled={busy}
                id="server-username"
                maxLength={32}
                onChange={(event) => setField("username", event.target.value)}
                required
                spellCheck={false}
                value={values.username}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="server-key">{t("servers.form.keyFile")}</Label>
              <Select
                disabled={busy || !keysAvailable}
                items={(keys ?? []).map((key) => ({ label: key.name, value: key.name }))}
                onValueChange={(value) => setField("keyFile", value ?? "")}
                value={values.keyFile === "" ? null : values.keyFile}
              >
                <SelectTrigger className="w-full" id="server-key">
                  <SelectValue placeholder={t("servers.form.keyPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {(keys ?? []).map((key) => (
                    <SelectItem key={key.name} value={key.name}>
                      {key.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="server-tags">{t("servers.form.tags")}</Label>
            <Input
              disabled={busy}
              id="server-tags"
              onChange={(event) => setField("tags", event.target.value)}
              value={values.tags}
            />
            <p className="text-muted-foreground text-xs">{t("servers.form.tagsHint")}</p>
          </div>

          {keys === null && !keysError ? (
            <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
              <KeyRound aria-hidden="true" className="size-3.5" />
              {t("servers.form.loadingKeys")}
            </p>
          ) : null}

          {keysError ? (
            <Alert variant="destructive">
              <AlertTitle>{t("servers.form.error.keys")}</AlertTitle>
            </Alert>
          ) : null}

          {keys !== null && keys.length === 0 ? (
            <Alert variant="destructive">
              <AlertTitle>{t("servers.form.noKeys")}</AlertTitle>
            </Alert>
          ) : null}

          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <ShieldCheck aria-hidden="true" className="size-3.5" />
            {fingerprint === null
              ? t("servers.form.fingerprintRequired")
              : t("servers.form.fingerprintConfirmed")}
          </p>

          {errorKey !== null ? (
            <p className="text-destructive text-sm" role="alert">
              {t(errorKey)}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button disabled={busy} onClick={onCancel} type="button" variant="outline">
            {t("common.cancel")}
          </Button>
          <Button
            disabled={busy || !keysAvailable}
            onClick={() => void handleProbe()}
            type="button"
            variant="secondary"
          >
            {probePending ? t("servers.form.probing") : t("servers.form.probe")}
          </Button>
          <Button
            disabled={!canSave}
            onClick={() => {
              if (fingerprint !== null) {
                void handleSave(fingerprint);
              }
            }}
            type="button"
          >
            {savePending ? t("servers.form.saving") : t("servers.form.save")}
          </Button>
        </DialogFooter>
      </DialogContent>

      <FingerprintDialog
        fingerprint={pendingFingerprint ?? ""}
        onConfirm={handleConfirmFingerprint}
        onOpenChange={(nextOpen) => {
          setFingerprintOpen(nextOpen);
          if (!nextOpen) {
            setPendingFingerprint(null);
          }
        }}
        open={fingerprintOpen && pendingFingerprint !== null}
        pending={savePending}
      />
    </>
  );
}
