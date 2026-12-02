"use client";

import { useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/lib/i18n/client";
import { MAX_PRIVATE_KEY_BYTES } from "@/lib/keys/limits";
import type { KeyMetadataDto } from "@/lib/keys/types";
import { keyUploadFormError } from "@/lib/keys/ui";

type InputMode = "file" | "text";

interface ApiErrorBody {
  error?: { code?: string };
}

interface KeysResponse {
  keys: KeyMetadataDto[];
}

export interface KeyManagerProps {
  initialKeys: KeyMetadataDto[];
  initialLoadError: boolean;
}

export function KeyManager({ initialKeys, initialLoadError }: KeyManagerProps) {
  const { t, locale } = useI18n();
  const fileInput = useRef<HTMLInputElement>(null);
  const [keys, setKeys] = useState(initialKeys);
  const [loading, setLoading] = useState(false);
  const [loadErrorKey, setLoadErrorKey] = useState<string | null>(
    initialLoadError ? "keys.list.error" : null,
  );
  const [mode, setMode] = useState<InputMode>("file");
  const [name, setName] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [fileName, setFileName] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [pending, setPending] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [successKey, setSuccessKey] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<KeyMetadataDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteErrorKey, setDeleteErrorKey] = useState<string | null>(null);

  async function loadKeys() {
    setLoading(true);
    setLoadErrorKey(null);

    try {
      const response = await fetch("/api/keys", { cache: "no-store" });

      if (!response.ok) {
        setLoadErrorKey(await fallbackErrorKey(response, "keys.list.error"));
        return;
      }

      const data = (await response.json()) as KeysResponse;
      setKeys(data.keys);
    } catch {
      setLoadErrorKey("keys.list.error");
    } finally {
      setLoading(false);
    }
  }

  async function readFile(file: File | undefined) {
    setErrorKey(null);
    setSuccessKey(null);

    if (file === undefined) {
      setPrivateKey("");
      setFileName("");
      return;
    }
    if (file.size > MAX_PRIVATE_KEY_BYTES) {
      setErrorKey("keys.form.fileTooLarge");
      setPrivateKey("");
      setFileName("");
      return;
    }

    try {
      setPrivateKey(await file.text());
      setFileName(file.name);
    } catch {
      setErrorKey("keys.form.readError");
      setPrivateKey("");
      setFileName("");
    }
  }

  function switchMode(next: InputMode) {
    setMode(next);
    setErrorKey(null);
    setSuccessKey(null);
    setPrivateKey("");
    setFileName("");
    if (fileInput.current !== null) {
      fileInput.current.value = "";
    }
  }

  async function upload() {
    setErrorKey(null);
    setSuccessKey(null);

    const validationError = keyUploadFormError({ name, privateKey });
    if (validationError !== null) {
      setErrorKey(validationError);
      return;
    }

    setPending(true);
    try {
      const response = await fetch("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          privateKey,
          ...(passphrase.length === 0 ? {} : { passphrase }),
        }),
      });

      if (!response.ok) {
        setErrorKey(await fallbackErrorKey(response, "keys.error"));
        return;
      }

      setSuccessKey("keys.form.success");
      setName("");
      await loadKeys();
    } catch {
      setErrorKey("keys.error");
    } finally {
      // Never retain key material or the passphrase after a submit attempt,
      // including failures, in React state or the file input.
      setPrivateKey("");
      setPassphrase("");
      setFileName("");
      if (fileInput.current !== null) {
        fileInput.current.value = "";
      }
      setPending(false);
    }
  }

  async function deleteSelected() {
    if (deleteTarget === null) {
      return;
    }

    setDeleting(true);
    setDeleteErrorKey(null);

    try {
      const response = await fetch(`/api/keys/${encodeURIComponent(deleteTarget.name)}`, {
        method: "DELETE",
      });

      if (!response.ok) {
        setDeleteErrorKey(await fallbackErrorKey(response, "keys.delete.error"));
        return;
      }

      setKeys((current) => current.filter((key) => key.name !== deleteTarget.name));
      setDeleteTarget(null);
    } catch {
      setDeleteErrorKey("keys.delete.error");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-8">
      <section className="space-y-4 rounded-xl border p-4 sm:p-6">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight">{t("keys.upload.title")}</h2>
          <p className="text-muted-foreground text-sm">{t("keys.upload.description")}</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="key-name">{t("keys.form.name")}</Label>
          <Input
            autoComplete="off"
            disabled={pending}
            id="key-name"
            maxLength={255}
            onChange={(event) => setName(event.target.value)}
            spellCheck={false}
            value={name}
          />
          <p className="text-muted-foreground text-xs">{t("keys.form.nameHint")}</p>
        </div>

        <div className="space-y-2">
          <span className="text-sm font-medium">{t("keys.form.source")}</span>
          <div aria-label={t("keys.form.source")} className="flex gap-2" role="group">
            <Button
              aria-pressed={mode === "file"}
              disabled={pending}
              onClick={() => switchMode("file")}
              size="sm"
              type="button"
              variant={mode === "file" ? "secondary" : "outline"}
            >
              {t("keys.form.mode.file")}
            </Button>
            <Button
              aria-pressed={mode === "text"}
              disabled={pending}
              onClick={() => switchMode("text")}
              size="sm"
              type="button"
              variant={mode === "text" ? "secondary" : "outline"}
            >
              {t("keys.form.mode.text")}
            </Button>
          </div>
        </div>

        {mode === "file" ? (
          <div className="space-y-2">
            <Label htmlFor="key-file">{t("keys.form.file")}</Label>
            <Input
              accept=".pem,.key,text/plain"
              disabled={pending}
              id="key-file"
              onChange={(event) => void readFile(event.target.files?.[0])}
              ref={fileInput}
              type="file"
            />
            {fileName.length > 0 && <p className="text-muted-foreground text-xs">{fileName}</p>}
            <p className="text-muted-foreground text-xs">{t("keys.form.fileHint")}</p>
          </div>
        ) : (
          <div className="space-y-2">
            <Label htmlFor="key-text">{t("keys.form.text")}</Label>
            <Textarea
              autoComplete="off"
              className="min-h-40 font-mono text-xs"
              disabled={pending}
              id="key-text"
              onChange={(event) => setPrivateKey(event.target.value)}
              placeholder={t("keys.form.textPlaceholder")}
              spellCheck={false}
              value={privateKey}
            />
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor="key-passphrase">{t("keys.form.passphrase")}</Label>
          <Input
            autoComplete="new-password"
            disabled={pending}
            id="key-passphrase"
            onChange={(event) => setPassphrase(event.target.value)}
            type="password"
            value={passphrase}
          />
          <p className="text-muted-foreground text-xs">{t("keys.form.passphraseHint")}</p>
        </div>

        {errorKey !== null && (
          <Alert variant="destructive">
            <AlertDescription>{t(errorKey)}</AlertDescription>
          </Alert>
        )}
        {successKey !== null && (
          <p className="text-sm text-emerald-600" role="status">
            {t(successKey)}
          </p>
        )}

        <Button disabled={pending} onClick={upload} type="button">
          {pending ? t("keys.form.submitting") : t("keys.form.submit")}
        </Button>
      </section>

      <section className="space-y-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight">{t("keys.list.title")}</h2>
          <p className="text-muted-foreground text-sm">{t("keys.list.description")}</p>
        </div>

        {loadErrorKey !== null && (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{t(loadErrorKey)}</span>
              <Button onClick={loadKeys} size="sm" type="button" variant="outline">
                {t("keys.list.retry")}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {loading && (
          <p className="text-muted-foreground text-sm" role="status">
            {t("keys.list.loading")}
          </p>
        )}

        {keys.length === 0 && loadErrorKey === null ? (
          <p className="text-muted-foreground rounded-xl border p-8 text-center text-sm">
            {t("keys.list.empty")}
          </p>
        ) : (
          keys.length > 0 && (
            <Table>
              <TableCaption className="sr-only">{t("keys.list.tableCaption")}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("keys.columns.name")}</TableHead>
                  <TableHead>{t("keys.columns.type")}</TableHead>
                  <TableHead>{t("keys.columns.size")}</TableHead>
                  <TableHead>{t("keys.columns.passphrase")}</TableHead>
                  <TableHead>{t("keys.columns.modified")}</TableHead>
                  <TableHead className="text-right">{t("keys.columns.actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {keys.map((key) => (
                  <TableRow key={key.name}>
                    <TableCell className="font-mono text-xs font-medium">{key.name}</TableCell>
                    <TableCell>{key.keyType ?? t("keys.type.unknown")}</TableCell>
                    <TableCell className="font-mono text-xs">{formatBytes(key.size)}</TableCell>
                    <TableCell>
                      <Badge variant={key.hasPassphrase ? "default" : "secondary"}>
                        {key.hasPassphrase ? t("keys.passphrase.yes") : t("keys.passphrase.no")}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">{formatDate(key.modifiedAt, locale)}</TableCell>
                    <TableCell>
                      <span className="flex justify-end">
                        <Button
                          aria-label={t("keys.actions.delete", { name: key.name })}
                          onClick={() => {
                            setDeleteErrorKey(null);
                            setDeleteTarget(key);
                          }}
                          size="sm"
                          type="button"
                          variant="destructive"
                        >
                          {t("keys.delete.confirm")}
                        </Button>
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )
        )}
      </section>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setDeleteTarget(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("keys.delete.title")}</DialogTitle>
            <DialogDescription>
              {t("keys.delete.description", { name: deleteTarget?.name ?? "" })}
            </DialogDescription>
          </DialogHeader>

          {deleteErrorKey !== null && (
            <Alert variant="destructive">
              <AlertDescription>{t(deleteErrorKey)}</AlertDescription>
            </Alert>
          )}

          <DialogFooter className="gap-2">
            <Button
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
              type="button"
              variant="outline"
            >
              {t("keys.delete.cancel")}
            </Button>
            <Button
              disabled={deleting}
              onClick={deleteSelected}
              type="button"
              variant="destructive"
            >
              {deleting ? t("keys.delete.pending") : t("keys.delete.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function formatBytes(size: number): string {
  if (size < 1024) {
    return `${size} B`;
  }

  return `${(size / 1024).toFixed(1)} KiB`;
}

function formatDate(value: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

async function fallbackErrorKey(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as ApiErrorBody;
    return typeof body.error?.code === "string" ? `errors.${body.error.code}` : fallback;
  } catch {
    return fallback;
  }
}
