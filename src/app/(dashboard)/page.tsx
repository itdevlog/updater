import Link from "next/link";

import { CheckAllButton, ServerQuickActions } from "@/components/dashboard/OverviewActions";
import { RecentJobs } from "@/components/dashboard/RecentJobs";
import { StatsCards } from "@/components/dashboard/StatsCards";
import { Badge } from "@/components/ui/badge";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { buttonVariants } from "@/components/ui/button";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/db/repositories/settings";
import type { ServerRow } from "@/lib/db/schema";
import { formatDateTime } from "@/lib/format";
import { getLocale, t } from "@/lib/i18n/server";
import { getOverviewData } from "@/lib/views/overview";

export const dynamic = "force-dynamic";

function statusVariant(status: string): "default" | "destructive" | "outline" {
  if (status === "online") {
    return "default";
  }
  if (status === "offline") {
    return "destructive";
  }
  return "outline";
}

function lastCheckOf(server: ServerRow): number | null {
  const values = [server.lastCheckAt, server.lastAptCheckAt].filter(
    (value): value is number => value !== null,
  );
  return values.length === 0 ? null : Math.max(...values);
}

export default async function OverviewPage() {
  const db = getDb();
  const locale = await getLocale(db);
  const settings = getSettings(db);
  const overview = await getOverviewData(db);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            {t(locale, "overview.title")}
          </h1>
          <p className="text-muted-foreground text-sm">{t(locale, "overview.description")}</p>
        </div>
        <CheckAllButton />
      </div>

      <StatsCards
        activeJobs={overview.activeJobs}
        lastCheck={overview.lastCheck}
        locale={locale}
        offline={overview.offline}
        online={overview.online}
        timeZone={settings.timezone}
        unknown={overview.unknown}
        updates={overview.updates}
      />

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t(locale, "overview.servers.title")}</CardTitle>
          <CardAction>
            <Link className={buttonVariants({ size: "sm", variant: "outline" })} href="/servers">
              {t(locale, "overview.servers.open")}
            </Link>
          </CardAction>
        </CardHeader>
        <CardContent>
          <div className="rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t(locale, "servers.columns.name")}</TableHead>
                  <TableHead>{t(locale, "servers.columns.host")}</TableHead>
                  <TableHead>{t(locale, "servers.columns.status")}</TableHead>
                  <TableHead>{t(locale, "overview.servers.lastCheck")}</TableHead>
                  <TableHead className="text-right">
                    {t(locale, "servers.columns.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {overview.servers.length === 0 ? (
                  <TableRow>
                    <TableCell className="text-muted-foreground py-8 text-center" colSpan={5}>
                      {t(locale, "servers.empty")}
                    </TableCell>
                  </TableRow>
                ) : (
                  overview.servers.map((server) => {
                    const lastCheck = lastCheckOf(server);
                    const unconfirmed = server.hostKeyFingerprint === null;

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
                            {t(locale, `servers.status.${server.status}`)}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {lastCheck === null
                            ? t(locale, "servers.never")
                            : formatDateTime(lastCheck, locale, settings.timezone)}
                        </TableCell>
                        <TableCell>
                          <ServerQuickActions
                            disabled={unconfirmed}
                            disabledTitle={
                              unconfirmed ? t(locale, "servers.detail.noFingerprint") : undefined
                            }
                            serverId={server.id}
                            serverName={server.name}
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <RecentJobs jobs={overview.recentJobs} locale={locale} timeZone={settings.timezone} />
    </div>
  );
}
