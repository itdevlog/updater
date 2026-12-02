"use client";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n/client";

export default function ServerDetailError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { t } = useI18n();

  return (
    <section className="space-y-4">
      <Alert variant="destructive">
        <AlertTitle>{t("serverDetail.loadError")}</AlertTitle>
        <AlertDescription>{t("serverDetail.loadErrorDescription")}</AlertDescription>
      </Alert>
      <Button onClick={reset} type="button">
        {t("serverDetail.retry")}
      </Button>
    </section>
  );
}
