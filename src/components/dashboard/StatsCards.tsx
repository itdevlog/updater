import { Activity, Clock, RefreshCw, Server } from "lucide-react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/format";
import { t, type Locale } from "@/lib/i18n/config";

export interface StatsCardsProps {
  locale: Locale;
  timeZone: string;
  online: number;
  offline: number;
  unknown: number;
  updates: number;
  activeJobs: number;
  lastCheck: number | null;
}

/** Headline counters for the overview page, derived from the overview view. */
export function StatsCards({
  locale,
  timeZone,
  online,
  offline,
  unknown,
  updates,
  activeJobs,
  lastCheck,
}: StatsCardsProps) {
  const cards = [
    {
      key: "servers",
      icon: Server,
      title: t(locale, "overview.stats.servers"),
      value: String(online + offline + unknown),
      hint: t(locale, "overview.stats.serversHint", { online, offline, unknown }),
    },
    {
      key: "updates",
      icon: RefreshCw,
      title: t(locale, "overview.stats.updates"),
      value: String(updates),
      hint: t(locale, "overview.stats.updatesHint"),
    },
    {
      key: "activeJobs",
      icon: Activity,
      title: t(locale, "overview.stats.activeJobs"),
      value: String(activeJobs),
      hint: t(locale, "overview.stats.activeJobsHint"),
    },
    {
      key: "lastCheck",
      icon: Clock,
      title: t(locale, "overview.stats.lastCheck"),
      value:
        lastCheck === null
          ? t(locale, "overview.stats.never")
          : formatDateTime(lastCheck, locale, timeZone),
      hint: t(locale, "overview.stats.lastCheckHint"),
    },
  ];

  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card) => {
        const Icon = card.icon;

        return (
          <Card key={card.key} size="sm">
            <CardHeader>
              <CardTitle className="text-muted-foreground flex items-center gap-2 text-sm font-normal">
                <Icon aria-hidden="true" className="size-4" />
                {card.title}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="font-heading text-2xl font-semibold tracking-tight">{card.value}</p>
              <p className="text-muted-foreground mt-1 text-xs">{card.hint}</p>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
