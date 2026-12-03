"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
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
import { useI18n } from "@/lib/i18n/client";
import type { ScanNetwork } from "@/lib/domain/settings";
import { authMethodLabelKey } from "@/lib/servers/auth-form";
import type { KeyFileDto, ServerDto } from "@/lib/servers/types";
import { upsertServer } from "@/lib/servers/ui-state";
import { ServerFormDialog } from "./ServerFormDialog";

export interface ServerTableProps {
  initialServers: ServerDto[];
  keys: KeyFileDto[];
  scanNetworks: ScanNetwork[];
}

interface ServersResponse {
  servers: ServerDto[];
}

interface ApiErrorBody {
  error?: { code?: string };
}

export function ServerTable({ initialServers, keys, scanNetworks }: ServerTableProps) {
  const { t } = useI18n();
  const [servers, setServers] = useState(initialServers);
  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ServerDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ServerDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteErrorKey, setDeleteErrorKey] = useState<string | null>(null);

  const tags = useMemo(
    () => [...new Set(servers.flatMap((server) => server.tags))].sort(),
    [servers],
  );

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();

    return servers.filter((server) => {
      if (tagFilter !== "" && !server.tags.includes(tagFilter)) {
        return false;
      }
      if (query.length === 0) {
        return true;
      }

      return [server.name, server.host, server.username, ...server.tags].some((value) =>
        value.toLowerCase().includes(query),
      );
    });
  }, [servers, search, tagFilter]);

  async function refresh() {
    setLoading(true);
    setErrorKey(null);

    try {
      const response = await fetch("/api/servers", { cache: "no-store" });

      if (!response.ok) {
        const code = await readErrorCode(response);
        setErrorKey(code === undefined ? "servers.error" : `errors.${code}`);
        return;
      }

      const data = (await response.json()) as ServersResponse;
      setServers(data.servers);
    } catch {
      setErrorKey("servers.error");
    } finally {
      setLoading(false);
    }
  }

  function openAdd() {
    setEditing(null);
    setFormOpen(true);
  }

  function openEdit(server: ServerDto) {
    setEditing(server);
    setFormOpen(true);
  }

  function onServerChange(updated: ServerDto) {
    setServers((current) => upsertServer(current, updated));
  }

  function onSaved(saved: ServerDto) {
    onServerChange(saved);
    setFormOpen(false);
  }

  async function deleteServer() {
    if (deleteTarget === null) {
      return;
    }

    setDeleting(true);
    setDeleteErrorKey(null);

    try {
      const response = await fetch(`/api/servers/${deleteTarget.id}`, {
        method: "DELETE",
      });

      if (!response.ok && response.status !== 404) {
        const code = await readErrorCode(response);
        setDeleteErrorKey(code === undefined ? "servers.delete.error" : `errors.${code}`);
        return;
      }

      setServers((current) => current.filter((server) => server.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch {
      setDeleteErrorKey("servers.delete.error");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-1 flex-col gap-3 sm:flex-row">
          <div className="flex-1 space-y-1">
            <Label htmlFor="server-search">{t("servers.searchLabel")}</Label>
            <Input
              id="server-search"
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("servers.searchPlaceholder")}
              type="search"
              value={search}
            />
          </div>
          <div className="space-y-1 sm:w-56">
            <Label htmlFor="server-tag-filter">{t("servers.tagFilterLabel")}</Label>
            <select
              className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
              id="server-tag-filter"
              onChange={(event) => setTagFilter(event.target.value)}
              value={tagFilter}
            >
              <option value="">{t("servers.allTags")}</option>
              {tags.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground text-sm">
            {t("servers.count", { count: filtered.length })}
          </span>
          <Button onClick={openAdd} type="button">
            {t("servers.add")}
          </Button>
        </div>
      </div>

      {errorKey !== null && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{t(errorKey)}</span>
            <Button onClick={refresh} size="sm" type="button" variant="outline">
              {t("servers.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {loading && (
        <p className="text-muted-foreground text-sm" role="status">
          {t("servers.loading")}
        </p>
      )}

      {servers.length === 0 ? (
        <p className="text-muted-foreground rounded-xl border p-8 text-center text-sm">
          {t("servers.empty")}
        </p>
      ) : filtered.length === 0 ? (
        <p className="text-muted-foreground rounded-xl border p-8 text-center text-sm">
          {t("servers.filterEmpty")}
        </p>
      ) : (
        <Table>
          <TableCaption className="sr-only">{t("servers.tableCaption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t("servers.columns.name")}</TableHead>
              <TableHead>{t("servers.columns.host")}</TableHead>
              <TableHead>{t("servers.columns.username")}</TableHead>
              <TableHead>{t("servers.columns.tags")}</TableHead>
              <TableHead>{t("servers.columns.fingerprint")}</TableHead>
              <TableHead>{t("servers.columns.status")}</TableHead>
              <TableHead className="text-right">{t("servers.columns.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((server) => (
              <TableRow key={server.id}>
                <TableCell className="font-medium">
                  <Link
                    className="underline-offset-4 hover:underline"
                    href={`/servers/${server.id}`}
                  >
                    {server.name}
                  </Link>
                </TableCell>
                <TableCell>
                  <span className="font-mono text-xs">{formatHost(server.host, server.port)}</span>
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-2">
                    {server.username}
                    <Badge variant="outline">{t(authMethodLabelKey(server.authMethod))}</Badge>
                  </span>
                </TableCell>
                <TableCell>
                  <span className="flex flex-wrap gap-1">
                    {server.tags.map((tag) => (
                      <Badge key={tag} variant="secondary">
                        {tag}
                      </Badge>
                    ))}
                  </span>
                </TableCell>
                <TableCell>
                  {server.hostKeyFingerprint === null ? (
                    <Badge variant="outline">{t("servers.fingerprint.unconfirmed")}</Badge>
                  ) : (
                    <code
                      className="block max-w-56 truncate font-mono text-xs"
                      title={server.hostKeyFingerprint}
                    >
                      {server.hostKeyFingerprint}
                    </code>
                  )}
                </TableCell>
                <TableCell>
                  <Badge variant={statusVariant(server.status)}>
                    {t(statusKey(server.status))}
                  </Badge>
                </TableCell>
                <TableCell>
                  <span className="flex justify-end gap-1">
                    <Button
                      aria-label={t("servers.actions.open", { name: server.name })}
                      render={<Link href={`/servers/${server.id}`} />}
                      size="sm"
                      variant="ghost"
                    >
                      {t("servers.actions.openShort")}
                    </Button>
                    <Button
                      aria-label={t("servers.actions.edit", { name: server.name })}
                      onClick={() => openEdit(server)}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      {t("servers.actions.editShort")}
                    </Button>
                    <Button
                      aria-label={t("servers.actions.delete", { name: server.name })}
                      onClick={() => {
                        setDeleteErrorKey(null);
                        setDeleteTarget(server);
                      }}
                      size="sm"
                      type="button"
                      variant="destructive"
                    >
                      {t("servers.actions.deleteShort")}
                    </Button>
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {formOpen && (
        <ServerFormDialog
          keys={keys}
          onOpenChange={setFormOpen}
          onSaved={onSaved}
          onServerChange={onServerChange}
          open={formOpen}
          scanNetworks={scanNetworks}
          server={editing}
        />
      )}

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
            <DialogTitle>{t("servers.delete.title")}</DialogTitle>
            <DialogDescription>
              {t("servers.delete.description", { name: deleteTarget?.name ?? "" })}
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

function statusKey(status: string): string {
  return status === "online" || status === "offline"
    ? `servers.status.${status}`
    : "servers.status.unknown";
}

function statusVariant(status: string): "default" | "destructive" | "secondary" {
  if (status === "online") {
    return "default";
  }
  if (status === "offline") {
    return "destructive";
  }

  return "secondary";
}

function formatHost(host: string, port: number): string {
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

async function readErrorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as ApiErrorBody;
    return typeof body.error?.code === "string" ? body.error.code : undefined;
  } catch {
    return undefined;
  }
}
