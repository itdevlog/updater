"use client";

import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "@/lib/i18n/client";

export default function ServerDetailLoading() {
  const { t } = useI18n();

  return (
    <section
      aria-busy="true"
      aria-label={t("serverDetail.loading")}
      className="space-y-6"
      role="status"
    >
      <Skeleton className="h-4 w-48" />
      <div className="space-y-2">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-4 w-96 max-w-full" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-9 w-full max-w-xl" />
      <div className="space-y-2">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
      <p className="text-muted-foreground text-sm">{t("serverDetail.loading")}</p>
    </section>
  );
}
