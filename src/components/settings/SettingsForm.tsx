"use client";

import { Save } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { actionErrorKey } from "@/components/servers/api-error";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { Settings } from "@/lib/domain/settings";
import { setLocaleAction } from "@/lib/i18n/actions";
import { useI18n } from "@/lib/i18n/client";
import type { Locale } from "@/lib/i18n/config";
import { shouldSyncLocale } from "@/lib/i18n/locale-sync";
import { settingsFormSchema } from "@/lib/validation/settings";

const MEGABYTE = 1024 * 1024;

interface FormState {
  checkIntervalHours: string;
  globalConcurrency: string;
  scanRoots: string;
  scanMaxDepth: string;
  jobRetentionDays: string;
  jobLogRetentionDays: string;
  checkRetentionDays: string;
  logMaxMegabytes: string;
  locale: Locale;
  timezone: string;
}

function formStateFor(settings: Settings): FormState {
  return {
    checkIntervalHours: String(settings.checkIntervalHours),
    globalConcurrency: String(settings.globalConcurrency),
    scanRoots: settings.scanRoots.join("\n"),
    scanMaxDepth: String(settings.scanMaxDepth),
    jobRetentionDays: String(settings.jobRetentionDays),
    jobLogRetentionDays: String(settings.jobLogRetentionDays),
    checkRetentionDays: String(settings.checkRetentionDays),
    logMaxMegabytes: String(Number((settings.logMaxBytes / MEGABYTE).toFixed(2))),
    locale: settings.locale,
    timezone: settings.timezone,
  };
}

function payloadFor(state: FormState): Record<string, unknown> {
  return {
    checkIntervalHours: Number(state.checkIntervalHours),
    globalConcurrency: Number(state.globalConcurrency),
    scanRoots: state.scanRoots
      .split("\n")
      .map((root) => root.trim())
      .filter((root) => root !== ""),
    scanMaxDepth: Number(state.scanMaxDepth),
    jobRetentionDays: Number(state.jobRetentionDays),
    jobLogRetentionDays: Number(state.jobLogRetentionDays),
    checkRetentionDays: Number(state.checkRetentionDays),
    logMaxBytes: Math.round(Number(state.logMaxMegabytes) * MEGABYTE),
    locale: state.locale,
    timezone: state.timezone.trim(),
  };
}

export interface SettingsFormProps {
  initialSettings: Settings;
}

interface NumberFieldProps {
  id: string;
  label: string;
  hint?: string;
  value: string;
  min: number;
  max: number;
  invalid?: boolean;
  onChange: (value: string) => void;
}

function NumberField({ id, label, hint, value, min, max, invalid, onChange }: NumberFieldProps) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        aria-invalid={invalid === true ? true : undefined}
        id={id}
        max={max}
        min={min}
        onChange={(event) => onChange(event.target.value)}
        step={1}
        type="number"
        value={value}
      />
      {hint === undefined ? null : <p className="text-muted-foreground text-xs">{hint}</p>}
    </div>
  );
}

/**
 * Edits every persisted setting. Numeric inputs are validated by the shared
 * settings schema before the PATCH request, so the browser and the server
 * agree on the same limits.
 */
export function SettingsForm({ initialSettings }: SettingsFormProps) {
  const { t } = useI18n();
  const router = useRouter();
  const [form, setForm] = useState<FormState>(() => formStateFor(initialSettings));
  const [fieldErrors, setFieldErrors] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function setField<K extends keyof FormState>(field: K, value: FormState[K]): void {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function submit(): Promise<void> {
    setErrorKey(null);
    setSaved(false);

    const parsed = settingsFormSchema.safeParse(payloadFor(form));
    if (!parsed.success) {
      setFieldErrors(
        new Set(
          parsed.error.issues
            .map((issue) => issue.path[0])
            .filter((field): field is string => typeof field === "string"),
        ),
      );
      setErrorKey("settings.form.invalid");
      return;
    }
    setFieldErrors(new Set());

    setPending(true);
    try {
      const response = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      if (!response.ok) {
        setErrorKey(await actionErrorKey(response, "settings.form.error"));
        return;
      }

      const settings = (await response.json()) as Settings;
      // The locale cookie wins over stored settings, so mirror a changed
      // language into the cookie or the UI would keep the old language.
      if (shouldSyncLocale(initialSettings.locale, settings.locale)) {
        await setLocaleAction(settings.locale);
      }
      setForm(formStateFor(settings));
      setSaved(true);
      router.refresh();
    } catch {
      setErrorKey("settings.form.error");
    } finally {
      setPending(false);
    }
  }

  const localeItems = [
    { label: t("locale.ru"), value: "ru" },
    { label: t("locale.en"), value: "en" },
  ];
  const invalid = (field: string): boolean => fieldErrors.has(field);

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {errorKey === null ? null : (
        <Alert variant="destructive">
          <AlertTitle>{t(errorKey)}</AlertTitle>
        </Alert>
      )}
      {saved ? (
        <Alert>
          <AlertTitle>{t("settings.form.saved")}</AlertTitle>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.sections.checks")}</CardTitle>
          <CardDescription>{t("settings.sections.checksDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <NumberField
            hint={t("settings.form.checkIntervalHint")}
            id="checkIntervalHours"
            invalid={invalid("checkIntervalHours")}
            label={t("settings.form.checkInterval")}
            max={168}
            min={1}
            onChange={(value) => setField("checkIntervalHours", value)}
            value={form.checkIntervalHours}
          />
          <NumberField
            hint={t("settings.form.globalConcurrencyHint")}
            id="globalConcurrency"
            invalid={invalid("globalConcurrency")}
            label={t("settings.form.globalConcurrency")}
            max={10}
            min={1}
            onChange={(value) => setField("globalConcurrency", value)}
            value={form.globalConcurrency}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.sections.discovery")}</CardTitle>
          <CardDescription>{t("settings.sections.discoveryDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="scanRoots">{t("settings.form.scanRoots")}</Label>
            <Textarea
              aria-invalid={invalid("scanRoots") ? true : undefined}
              className="min-h-24 font-mono text-xs"
              id="scanRoots"
              onChange={(event) => setField("scanRoots", event.target.value)}
              value={form.scanRoots}
            />
            <p className="text-muted-foreground text-xs">{t("settings.form.scanRootsHint")}</p>
          </div>
          <NumberField
            hint={t("settings.form.scanMaxDepthHint")}
            id="scanMaxDepth"
            invalid={invalid("scanMaxDepth")}
            label={t("settings.form.scanMaxDepth")}
            max={8}
            min={1}
            onChange={(value) => setField("scanMaxDepth", value)}
            value={form.scanMaxDepth}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.sections.retention")}</CardTitle>
          <CardDescription>{t("settings.sections.retentionDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <NumberField
            hint={t("settings.form.retentionHint")}
            id="jobRetentionDays"
            invalid={invalid("jobRetentionDays")}
            label={t("settings.form.jobRetentionDays")}
            max={3650}
            min={1}
            onChange={(value) => setField("jobRetentionDays", value)}
            value={form.jobRetentionDays}
          />
          <NumberField
            hint={t("settings.form.retentionHint")}
            id="jobLogRetentionDays"
            invalid={invalid("jobLogRetentionDays")}
            label={t("settings.form.jobLogRetentionDays")}
            max={3650}
            min={1}
            onChange={(value) => setField("jobLogRetentionDays", value)}
            value={form.jobLogRetentionDays}
          />
          <NumberField
            hint={t("settings.form.retentionHint")}
            id="checkRetentionDays"
            invalid={invalid("checkRetentionDays")}
            label={t("settings.form.checkRetentionDays")}
            max={3650}
            min={1}
            onChange={(value) => setField("checkRetentionDays", value)}
            value={form.checkRetentionDays}
          />
          <NumberField
            hint={t("settings.form.logMaxMegabytesHint")}
            id="logMaxMegabytes"
            invalid={invalid("logMaxBytes")}
            label={t("settings.form.logMaxMegabytes")}
            max={100}
            min={1}
            onChange={(value) => setField("logMaxMegabytes", value)}
            value={form.logMaxMegabytes}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.sections.interface")}</CardTitle>
          <CardDescription>{t("settings.sections.interfaceDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="locale">{t("settings.form.locale")}</Label>
            <Select
              items={localeItems}
              onValueChange={(value) => setField("locale", (value ?? "ru") as Locale)}
              value={form.locale}
            >
              <SelectTrigger aria-label={t("settings.form.locale")} id="locale" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {localeItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="timezone">{t("settings.form.timezone")}</Label>
            <Input
              aria-invalid={invalid("timezone") ? true : undefined}
              id="timezone"
              onChange={(event) => setField("timezone", event.target.value)}
              value={form.timezone}
            />
            <p className="text-muted-foreground text-xs">{t("settings.form.timezoneHint")}</p>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button disabled={pending} type="submit">
          <Save aria-hidden="true" />
          {pending ? t("settings.form.saving") : t("common.save")}
        </Button>
      </div>
    </form>
  );
}
