import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Service } from "@/lib/domain/service";
import { t, type Locale } from "@/lib/i18n/config";

import { FoundActions } from "./FoundActions";

function suggestedStrategy(service: Service, locale: Locale): string {
  switch (service.type) {
    case "compose":
      return `${t(locale, "services.type.compose")} · ${service.config.projectName}`;
    case "git":
      return service.config.buildCommand ?? t(locale, "found.strategy.monitoring");
    case "systemd":
      return service.config.updateCommand ?? service.config.unit;
    case "container":
      return service.config.image;
  }
}

export interface FoundTableProps {
  services: Service[];
  locale: Locale;
}

/** Discovered candidates with enable, ignore and configure actions. */
export function FoundTable({ services, locale }: FoundTableProps) {
  return (
    <div className="rounded-xl border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t(locale, "found.columns.type")}</TableHead>
            <TableHead>{t(locale, "found.columns.name")}</TableHead>
            <TableHead>{t(locale, "found.columns.path")}</TableHead>
            <TableHead>{t(locale, "found.columns.strategy")}</TableHead>
            <TableHead className="text-right">{t(locale, "found.columns.actions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {services.length === 0 ? (
            <TableRow>
              <TableCell className="text-muted-foreground py-8 text-center" colSpan={5}>
                {t(locale, "found.empty")}
              </TableCell>
            </TableRow>
          ) : (
            services.map((service) => (
              <TableRow key={service.id}>
                <TableCell>
                  <Badge variant="outline">{t(locale, `services.type.${service.type}`)}</Badge>
                </TableCell>
                <TableCell className="font-medium">{service.name}</TableCell>
                <TableCell className="text-muted-foreground font-mono text-xs">
                  {service.path ?? "—"}
                </TableCell>
                <TableCell className="text-muted-foreground font-mono text-xs">
                  {suggestedStrategy(service, locale)}
                </TableCell>
                <TableCell className="text-right">
                  <FoundActions serviceId={service.id} />
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}
