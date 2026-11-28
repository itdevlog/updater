"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Service } from "@/lib/domain/service";
import { serviceConfigSchema } from "@/lib/domain/service-config";
import type { ServiceType } from "@/lib/domain/types";
import { useI18n } from "@/lib/i18n/client";
import { serviceFormErrorKey } from "@/lib/validation/service-form-errors";

import { actionErrorKey } from "../servers/api-error";

export interface ServiceConfigEditorProps {
  service: Service;
}

type Values = Record<string, string>;

interface FieldDefinition {
  key: string;
  labelKey: string;
  hintKey?: string;
  multiline?: boolean;
  type?: "text" | "restartKind";
}

function lines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function nullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function initialValues(service: Service): Values {
  switch (service.type) {
    case "compose":
      return {
        projectName: service.config.projectName,
        configFiles: service.config.configFiles.join("\n"),
        workdir: service.config.workdir,
        buildServices: service.config.buildServices.join("\n"),
      };
    case "git":
      return {
        repoPath: service.config.repoPath,
        branch: service.config.branch ?? "",
        remote: service.config.remote ?? "",
        buildCommand: service.config.buildCommand ?? "",
        restartCommand: service.config.restartCommand ?? "",
        restartKind: service.config.restartKind ?? "",
        systemdUnit: service.config.systemdUnit ?? "",
        composeProject: service.config.composeProject ?? "",
      };
    case "systemd":
      return {
        unit: service.config.unit,
        repoPath: service.config.repoPath ?? "",
        updateCommand: service.config.updateCommand ?? "",
      };
    case "container":
      return {
        containerName: service.config.containerName,
        image: service.config.image,
      };
  }
}

function fieldsFor(type: ServiceType): FieldDefinition[] {
  switch (type) {
    case "compose":
      return [
        { key: "projectName", labelKey: "services.form.projectName" },
        {
          key: "configFiles",
          labelKey: "services.form.configFiles",
          hintKey: "services.form.configFilesHint",
          multiline: true,
        },
        { key: "workdir", labelKey: "services.form.workdir" },
        {
          key: "buildServices",
          labelKey: "services.form.buildServices",
          hintKey: "services.form.buildServicesHint",
          multiline: true,
        },
      ];
    case "git":
      return [
        { key: "repoPath", labelKey: "services.form.repoPath" },
        { key: "branch", labelKey: "services.form.branch" },
        { key: "remote", labelKey: "services.form.remote" },
        {
          key: "buildCommand",
          labelKey: "services.form.buildCommand",
          multiline: true,
        },
        {
          key: "restartCommand",
          labelKey: "services.form.restartCommand",
          multiline: true,
        },
        { key: "restartKind", labelKey: "services.form.restartKind", type: "restartKind" },
        { key: "systemdUnit", labelKey: "services.form.systemdUnit" },
        { key: "composeProject", labelKey: "services.form.composeProject" },
      ];
    case "systemd":
      return [
        { key: "unit", labelKey: "services.form.unit" },
        { key: "repoPath", labelKey: "services.form.repoPath" },
        {
          key: "updateCommand",
          labelKey: "services.form.updateCommand",
          multiline: true,
        },
      ];
    case "container":
      return [
        { key: "containerName", labelKey: "services.form.containerName" },
        { key: "image", labelKey: "services.form.image" },
      ];
  }
}

function configFromValues(type: ServiceType, values: Values): unknown {
  switch (type) {
    case "compose":
      return {
        projectName: values.projectName ?? "",
        configFiles: lines(values.configFiles ?? ""),
        workdir: values.workdir ?? "",
        buildServices: lines(values.buildServices ?? ""),
      };
    case "git":
      return {
        repoPath: values.repoPath ?? "",
        branch: nullable(values.branch ?? ""),
        remote: nullable(values.remote ?? ""),
        buildCommand: nullable(values.buildCommand ?? ""),
        restartCommand: nullable(values.restartCommand ?? ""),
        restartKind: nullable(values.restartKind ?? ""),
        systemdUnit: nullable(values.systemdUnit ?? ""),
        composeProject: nullable(values.composeProject ?? ""),
      };
    case "systemd":
      return {
        unit: values.unit ?? "",
        repoPath: nullable(values.repoPath ?? ""),
        updateCommand: nullable(values.updateCommand ?? ""),
      };
    case "container":
      return {
        containerName: values.containerName ?? "",
        image: values.image ?? "",
      };
  }
}

const RESTART_KINDS = ["systemd", "compose", "custom"] as const;

/**
 * Type-specific strategy editor. Every submit is validated with the shared
 * `serviceConfigSchema(type)` before `PATCH /api/services/:id`, so the editor
 * cannot drift from what the updater will execute. Standalone container config
 * is read-only by design.
 */
export function ServiceConfigEditor({ service }: ServiceConfigEditorProps) {
  const { t } = useI18n();
  const router = useRouter();
  const [name, setName] = useState(service.name);
  const [values, setValues] = useState<Values>(() => initialValues(service));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [validationError, setValidationError] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const readOnly = service.type === "container";
  const fields = fieldsFor(service.type);

  function setField(key: string, value: string): void {
    setValues((current) => ({ ...current, [key]: value }));
    setSaved(false);
  }

  async function save(): Promise<void> {
    setErrorKey(null);
    setValidationError(null);
    setFieldErrors({});

    const config = configFromValues(service.type, values);
    const parsed = serviceConfigSchema(service.type).safeParse(config);
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "");
        if (key !== "" && errors[key] === undefined) {
          errors[key] = serviceFormErrorKey(issue);
        }
      }
      setFieldErrors(errors);
      setValidationError(
        parsed.error.issues[0] === undefined
          ? "services.form.error"
          : serviceFormErrorKey(parsed.error.issues[0]),
      );
      return;
    }

    setSaving(true);
    try {
      const trimmedName = name.trim();
      const response = await fetch(`/api/services/${service.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmedName, config: parsed.data }),
      });
      if (!response.ok) {
        setErrorKey(await actionErrorKey(response, "services.form.error"));
        return;
      }

      setSaved(true);
      router.refresh();
    } catch {
      setErrorKey("services.form.error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">{t("services.detail.config.description")}</p>

      {readOnly ? (
        <Alert>
          <AlertTitle>{t("services.detail.configReadOnly")}</AlertTitle>
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="service-name">{t("services.form.name")}</Label>
          <Input
            disabled={readOnly}
            id="service-name"
            onChange={(event) => {
              setName(event.target.value);
              setSaved(false);
            }}
            value={name}
          />
        </div>

        {fields.map((field) => {
          const id = `service-${field.key}`;
          const value = values[field.key] ?? "";
          const error = fieldErrors[field.key];
          const multiline = field.multiline === true;

          return (
            <div
              className={multiline ? "space-y-1.5 sm:col-span-2" : "space-y-1.5"}
              key={field.key}
            >
              <Label htmlFor={id}>{t(field.labelKey)}</Label>
              {field.type === "restartKind" ? (
                <select
                  aria-invalid={error !== undefined}
                  className="border-input focus-visible:border-ring focus-visible:ring-ring/50 dark:bg-input/30 h-8 w-full rounded-lg border bg-transparent px-2.5 text-sm outline-none focus-visible:ring-3 disabled:cursor-not-allowed disabled:opacity-50"
                  disabled={readOnly}
                  id={id}
                  onChange={(event) => setField(field.key, event.target.value)}
                  value={value}
                >
                  <option value="">{t("services.form.restartKind.none")}</option>
                  {RESTART_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {t(`services.form.restartKind.${kind}`)}
                    </option>
                  ))}
                </select>
              ) : multiline ? (
                <Textarea
                  aria-invalid={error !== undefined}
                  disabled={readOnly}
                  id={id}
                  onChange={(event) => setField(field.key, event.target.value)}
                  rows={4}
                  value={value}
                />
              ) : (
                <Input
                  aria-invalid={error !== undefined}
                  disabled={readOnly}
                  id={id}
                  onChange={(event) => setField(field.key, event.target.value)}
                  value={value}
                />
              )}
              {field.hintKey !== undefined ? (
                <p className="text-muted-foreground text-xs">{t(field.hintKey)}</p>
              ) : null}
              {error !== undefined ? (
                <p className="text-destructive text-xs" role="alert">
                  {t(error)}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>

      {validationError !== null ? (
        <p className="text-destructive text-sm" role="alert">
          {t(validationError)}
        </p>
      ) : null}

      {errorKey !== null ? (
        <p className="text-destructive text-sm" role="alert">
          {t(errorKey)}
        </p>
      ) : null}

      {saved ? (
        <p className="text-sm text-emerald-600 dark:text-emerald-400" role="status">
          {t("services.form.saved")}
        </p>
      ) : null}

      {!readOnly ? (
        <div className="flex justify-end">
          <Button disabled={saving} onClick={() => void save()} type="button">
            {saving ? t("services.form.saving") : t("services.form.save")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
