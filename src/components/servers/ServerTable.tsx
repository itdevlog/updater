"use client";

import { Eye, Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ServerRow } from "@/lib/db/schema";
import { useI18n } from "@/lib/i18n/client";

import { apiErrorKey } from "./api-error";
import { ServerFormDialog } from "./ServerFormDialog";

const ALL_TAGS = "__all__";

export interface ServerTableProps {
  initialServers: ServerRow[];
}

export function ServerTable({ initialServers }: ServerTableProps) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [servers, setServers] = useState<ServerRow[]>(initialServers);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState(ALL_TAGS);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ServerRow | null>(null);
  const [deleting, setDeleting] = useState<ServerRow | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
      }),
    [locale],
  );

  const availableTags = useMemo(() => {
    const tags = new Set<string>();
    for (const server of servers) {
      for (const serverTag of server.tags) {
        tags.add(serverTag);
      }
    }
    return [...tags].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }, [servers]);

  const visibleServers = useMemo(() => {
    const needle = query.trim().toLowerCase();

    return [...servers]
      .filter(
        (server) =>
          needle === "" ||
          server.name.toLowerCase().includes(needle) ||
          server.host.toLowerCase().includes(needle),
      )
      .filter((server) => tag === ALL_TAGS || server.tags.includes(tag))
      .sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      );
  }, [servers, query, tag]);

  function openAdd(): void {
    setEditing(null);
    setFormOpen(true);
  }

  function openEdit(server: ServerRow): void {
    setEditing(server);
    setFormOpen(true);
  }

  function handleSaved(saved: ServerRow): void {
    setServers((current) => {
      const index = current.findIndex((server) => server.id === saved.id);
      if (index === -1) {
        return [...current, saved];
      }
      const next = [...current];
      next[index] = saved;
      return next;
    });
    router.refresh();
  }

  async function handleDelete(): Promise<void> {
    if (deleting === null) {
      return;
    }

    setDeleteError(null);
    setDeletePending(true);
    try {
      const response = await fetch(`/api/servers/${deleting.id}`, { method: "DELETE" });
      if (!response.ok) {
        setDeleteError(await apiErrorKey(response, "servers.delete.error"));
        return;
      }

      setServers((current) => current.filter((server) => server.id !== deleting.id));
      setDeleting(null);
      router.refresh();
    } catch {
      setDeleteError(t("servers.delete.error"));
    } finally {
      setDeletePending(false);
    }
  }

  function statusVariant(status: string): "default" | "destructive" | "outline" {
    if (status === "online") {
      return "default";
    }
    if (status === "offline") {
      return "destructive";
    }
    return "outline";
  }

  const tagItems = [
    { label: t("servers.allTags"), value: ALL_TAGS },
    ...availableTags.map((value) => ({ label: value, value })),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Input
          aria-label={t("servers.search")}
          className="sm:max-w-xs"
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("servers.searchPlaceholder")}
          type="search"
          value={query}
        />
        <Select items={tagItems} onValueChange={(value) => setTag(value ?? ALL_TAGS)} value={tag}>
          <SelectTrigger aria-label={t("servers.filterTag")} className="w-full sm:w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {tagItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button className="sm:ml-auto" onClick={openAdd} type="button">
          <Plus aria-hidden="true" />
          {t("servers.add")}
        </Button>
      </div>

      <div className="rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("servers.columns.name")}</TableHead>
              <TableHead>{t("servers.columns.host")}</TableHead>
              <TableHead>{t("servers.columns.status")}</TableHead>
              <TableHead>{t("servers.columns.os")}</TableHead>
              <TableHead>{t("servers.columns.lastSeen")}</TableHead>
              <TableHead>{t("servers.columns.tags")}</TableHead>
              <TableHead className="text-right">{t("servers.columns.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleServers.length === 0 ? (
              <TableRow>
                <TableCell className="text-muted-foreground py-8 text-center" colSpan={7}>
                  {servers.length === 0 ? t("servers.empty") : t("servers.noResults")}
                </TableCell>
              </TableRow>
            ) : (
              visibleServers.map((server) => {
                const os = [server.osName, server.osVersion].filter(Boolean).join(" ");

                return (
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
                      <span className="font-mono text-xs">
                        {server.host}:{server.port}
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge variant={statusVariant(server.status)}>
                        {t(`servers.status.${server.status}`)}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{os === "" ? "—" : os}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {server.lastSeenAt === null
                        ? t("servers.never")
                        : dateFormatter.format(server.lastSeenAt)}
                    </TableCell>
                    <TableCell>
                      {server.tags.length === 0 ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <span className="flex flex-wrap gap-1">
                          {server.tags.map((serverTag) => (
                            <Badge key={serverTag} variant="secondary">
                              {serverTag}
                            </Badge>
                          ))}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <span className="flex justify-end gap-1">
                        <Link
                          aria-label={`${t("servers.open")}: ${server.name}`}
                          className={buttonVariants({ size: "icon-sm", variant: "ghost" })}
                          href={`/servers/${server.id}`}
                        >
                          <Eye aria-hidden="true" />
                        </Link>
                        <Button
                          aria-label={`${t("common.edit")}: ${server.name}`}
                          onClick={() => openEdit(server)}
                          size="icon-sm"
                          type="button"
                          variant="ghost"
                        >
                          <Pencil aria-hidden="true" />
                        </Button>
                        <Button
                          aria-label={`${t("common.delete")}: ${server.name}`}
                          onClick={() => {
                            setDeleteError(null);
                            setDeleting(server);
                          }}
                          size="icon-sm"
                          type="button"
                          variant="ghost"
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </span>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      <ServerFormDialog
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) {
            setEditing(null);
          }
        }}
        onSaved={handleSaved}
        open={formOpen}
        server={editing}
      />

      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setDeleting(null);
          }
        }}
        open={deleting !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("servers.delete.title")}</DialogTitle>
            <DialogDescription>
              {t("servers.delete.description", { name: deleting?.name ?? "" })}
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
              onClick={() => setDeleting(null)}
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
