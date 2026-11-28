import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Service } from "@/lib/domain/service";
import type { ServiceState, ServiceStatus } from "@/lib/domain/types";
import { formatDateTime, shortDigest } from "@/lib/format";
import { t, type Locale } from "@/lib/i18n/config";

function stateVariant(state: ServiceState): "default" | "secondary" | "destructive" | "outline" {
  switch (state) {
    case "enabled":
      return "default";
    case "missing":
      return "destructive";
    case "ignored":
      return "secondary";
    default:
      return "outline";
  }
}

function statusVariant(status: ServiceStatus): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "ok":
      return "default";
    case "update_available":
      return "secondary";
    case "error":
      return "destructive";
    default:
      return "outline";
  }
}

function versionText(value: string | null): string {
  if (value === null || value === "") {
    return "—";
  }
  if (/^(?:.*@)?sha(?:256|512):/i.test(value)) {
    return shortDigest(value);
  }
  return value;
}

export interface ServiceTableProps {
  services: Service[];
  locale: Locale;
}

/** Read-only table of the services owned by a server. */
export function ServiceTable({ services, locale }: ServiceTableProps) {
  return (
    <div className="rounded-xl border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t(locale, "services.columns.name")}</TableHead>
            <TableHead>{t(locale, "services.columns.type")}</TableHead>
            <TableHead>{t(locale, "services.columns.state")}</TableHead>
            <TableHead>{t(locale, "services.columns.status")}</TableHead>
            <TableHead>{t(locale, "services.columns.currentVersion")}</TableHead>
            <TableHead>{t(locale, "services.columns.availableVersion")}</TableHead>
            <TableHead>{t(locale, "services.columns.lastChecked")}</TableHead>
            <TableHead className="text-right">{t(locale, "services.columns.actions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {services.length === 0 ? (
            <TableRow>
              <TableCell className="text-muted-foreground py-8 text-center" colSpan={8}>
                {t(locale, "services.empty")}
              </TableCell>
            </TableRow>
          ) : (
            services.map((service) => (
              <TableRow key={service.id}>
                <TableCell>
                  <Link
                    className="font-medium underline-offset-4 hover:underline"
                    href={`/services/${service.id}`}
                  >
                    {service.name}
                  </Link>
                  <p className="text-muted-foreground font-mono text-xs">{service.identifier}</p>
                </TableCell>
                <TableCell>
                  <Badge variant="outline">{t(locale, `services.type.${service.type}`)}</Badge>
                </TableCell>
                <TableCell>
                  <Badge variant={stateVariant(service.state)}>
                    {t(locale, `services.state.${service.state}`)}
                  </Badge>
                </TableCell>
                <TableCell>
                  <Badge variant={statusVariant(service.status)}>
                    {t(locale, `services.status.${service.status}`)}
                  </Badge>
                </TableCell>
                <TableCell className="text-muted-foreground font-mono text-xs">
                  {versionText(service.currentVersion)}
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {service.updateAvailable ? (
                    <span className="text-primary font-medium">
                      {versionText(service.availableVersion)}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">
                      {versionText(service.availableVersion)}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {service.lastCheckedAt === null
                    ? t(locale, "services.neverChecked")
                    : formatDateTime(service.lastCheckedAt, locale)}
                </TableCell>
                <TableCell className="text-right">
                  <Link
                    className={buttonVariants({ size: "sm", variant: "outline" })}
                    href={`/services/${service.id}`}
                  >
                    {t(locale, "services.open")}
                  </Link>
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}
