"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Settings } from "@/lib/domain/settings";
import { useI18n } from "@/lib/i18n/client";
import { settingsFormSchema } from "@/lib/validation/settings";

interface FormValues {
  checkIntervalHours: string;
  globalConcurrency: string;
  scanRoots: string;
  scanMaxDepth: string;
  jobLogRetentionDays: string;
  jobRetentionDays: string;
  checkRetentionDays: string;
  logMaxBytes: string;
  locale: "ru" | "en";
  timezone: string;
  scanNetworks: string;
}

export function SettingsForm({ initialSettings }: { initialSettings: Settings }) {
  const { t } = useI18n();
  const router = useRouter();
  const [values, setValues] = useState<FormValues>(() => toFormValues(initialSettings));
  const [saved, setSaved] = useState<Settings>(initialSettings);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [invalidFields, setInvalidFields] = useState<string[]>([]);

  function update<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
    setInvalidFields((current) => current.filter((field) => field !== key));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorKey(null);

    const parsed = settingsFormSchema.safeParse(values);
    if (!parsed.success) {
      setInvalidFields(
        [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "")))].filter(
          (field) => field.length > 0,
        ),
      );
      setErrorKey("settings.form.invalid");
      return;
    }

    setBusy(true);
    try {
      const response = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      if (!response.ok) {
        setErrorKey(await errorKeyFor(response, "settings.form.error"));
        return;
      }

      const next = (await response.json()) as Settings;
      setSaved(next);
      setValues(toFormValues(next));
      setInvalidFields([]);
      toast.success(t("settings.form.saved"));
      router.refresh();
    } catch {
      setErrorKey("settings.form.error");
    } finally {
      setBusy(false);
    }
  }

  const fieldProps = (name: keyof FormValues) => ({
    "aria-invalid": invalidFields.includes(name),
    disabled: busy,
  });

  return (
    <form className="space-y-4" onSubmit={submit}>
      {errorKey !== null && (
        <Alert aria-live="polite" variant="destructive">
          <AlertDescription>{t(errorKey)}</AlertDescription>
        </Alert>
      )}

      <Alert>
        <AlertDescription>{t("settings.form.runtimeNote")}</AlertDescription>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.form.section.checks")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <NumberField
            hint={t("settings.form.checkIntervalHoursHint")}
            id="settings-check-interval"
            label={t("settings.form.checkIntervalHours")}
            onChange={(value) => update("checkIntervalHours", value)}
            value={values.checkIntervalHours}
            {...fieldProps("checkIntervalHours")}
          />
          <NumberField
            hint={t("settings.form.globalConcurrencyHint")}
            id="settings-global-concurrency"
            label={t("settings.form.globalConcurrency")}
            onChange={(value) => update("globalConcurrency", value)}
            value={values.globalConcurrency}
            {...fieldProps("globalConcurrency")}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.form.section.discovery")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="settings-scan-roots">{t("settings.form.scanRoots")}</Label>
            <Textarea
              {...fieldProps("scanRoots")}
              id="settings-scan-roots"
              onChange={(event) => update("scanRoots", event.target.value)}
              rows={4}
              value={values.scanRoots}
            />
            <p className="text-muted-foreground text-xs">{t("settings.form.scanRootsHint")}</p>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="settings-scan-networks">{t("settings.form.scanNetworks")}</Label>
            <Textarea
              {...fieldProps("scanNetworks")}
              id="settings-scan-networks"
              onChange={(event) => update("scanNetworks", event.target.value)}
              rows={3}
              value={values.scanNetworks}
            />
            <p className="text-muted-foreground text-xs">{t("settings.form.scanNetworksHint")}</p>
          </div>
          <NumberField
            hint={t("settings.form.scanMaxDepthHint")}
            id="settings-scan-depth"
            label={t("settings.form.scanMaxDepth")}
            onChange={(value) => update("scanMaxDepth", value)}
            value={values.scanMaxDepth}
            {...fieldProps("scanMaxDepth")}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.form.section.retention")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <NumberField
            id="settings-job-log-retention"
            label={t("settings.form.jobLogRetentionDays")}
            onChange={(value) => update("jobLogRetentionDays", value)}
            value={values.jobLogRetentionDays}
            {...fieldProps("jobLogRetentionDays")}
          />
          <NumberField
            id="settings-job-retention"
            label={t("settings.form.jobRetentionDays")}
            onChange={(value) => update("jobRetentionDays", value)}
            value={values.jobRetentionDays}
            {...fieldProps("jobRetentionDays")}
          />
          <NumberField
            id="settings-check-retention"
            label={t("settings.form.checkRetentionDays")}
            onChange={(value) => update("checkRetentionDays", value)}
            value={values.checkRetentionDays}
            {...fieldProps("checkRetentionDays")}
          />
          <NumberField
            hint={t("settings.form.logMaxBytesHint")}
            id="settings-log-max-bytes"
            label={t("settings.form.logMaxBytes")}
            onChange={(value) => update("logMaxBytes", value)}
            value={values.logMaxBytes}
            {...fieldProps("logMaxBytes")}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.form.section.language")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="settings-locale">{t("settings.form.locale")}</Label>
            <select
              {...fieldProps("locale")}
              className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
              id="settings-locale"
              onChange={(event) => update("locale", event.target.value as "ru" | "en")}
              value={values.locale}
            >
              <option value="ru">{t("locale.ru")}</option>
              <option value="en">{t("locale.en")}</option>
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="settings-timezone">{t("settings.form.timezone")}</Label>
            <Input
              {...fieldProps("timezone")}
              id="settings-timezone"
              onChange={(event) => update("timezone", event.target.value)}
              value={values.timezone}
            />
            <p className="text-muted-foreground text-xs">{t("settings.form.timezoneHint")}</p>
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={busy} type="submit">
          {busy ? t("settings.form.saving") : t("settings.form.save")}
        </Button>
        <p className="text-muted-foreground text-xs" role="status">
          {t("settings.form.savedValue", {
            locale: t(`locale.${saved.locale}`),
            timezone: saved.timezone,
          })}
        </p>
      </div>
    </form>
  );
}

function NumberField({
  id,
  label,
  hint,
  value,
  onChange,
  disabled,
  "aria-invalid": ariaInvalid,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  "aria-invalid"?: boolean;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        aria-invalid={ariaInvalid}
        disabled={disabled}
        id={id}
        inputMode="numeric"
        min={1}
        onChange={(event) => onChange(event.target.value)}
        step={1}
        type="number"
        value={value}
      />
      {hint !== undefined && <p className="text-muted-foreground text-xs">{hint}</p>}
    </div>
  );
}

function toFormValues(settings: Settings): FormValues {
  return {
    checkIntervalHours: String(settings.checkIntervalHours),
    globalConcurrency: String(settings.globalConcurrency),
    scanRoots: settings.scanRoots.join("\n"),
    scanMaxDepth: String(settings.scanMaxDepth),
    jobLogRetentionDays: String(settings.jobLogRetentionDays),
    jobRetentionDays: String(settings.jobRetentionDays),
    checkRetentionDays: String(settings.checkRetentionDays),
    logMaxBytes: String(settings.logMaxBytes),
    locale: settings.locale,
    timezone: settings.timezone,
    scanNetworks: settings.scanNetworks.map(({ cidr, port }) => `${cidr} ${port}`).join("\n"),
  };
}

async function errorKeyFor(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { code?: string } };
    return body.error?.code === undefined ? fallback : `errors.${body.error.code}`;
  } catch {
    return fallback;
  }
}
