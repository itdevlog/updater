"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { buildStructuredRestart } from "@/lib/domain/restart";
import type { Service } from "@/lib/domain/service";
import type { GitConfig } from "@/lib/domain/service-config";
import { useI18n } from "@/lib/i18n/client";
import { configDiffRows, isStandaloneSystemdConfig } from "@/lib/views/service-detail-state";

export interface ServiceConfigEditorProps {
  service: Service;
  onSaved?: (service: Service) => void;
}

interface Baseline {
  name: string;
  config: Record<string, unknown>;
}

/**
 * Type-specific config editor. Structured restart-target changes rebuild the
 * persisted restart command through the domain builder and show the exact
 * before/after diff before saving. Container services stay read-only.
 */
export function ServiceConfigEditor({ service, onSaved }: ServiceConfigEditorProps) {
  const { t } = useI18n();
  const router = useRouter();
  const initialConfig = service.config as unknown as Record<string, unknown>;
  const [baseline, setBaseline] = useState<Baseline>({
    name: service.name,
    config: structuredClone(initialConfig),
  });
  const [name, setName] = useState(service.name);
  const [config, setConfig] = useState<Record<string, unknown>>(structuredClone(initialConfig));
  const [saving, setSaving] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [composeFilesText, setComposeFilesText] = useState("");
  const [composeWorkdir, setComposeWorkdirValue] = useState(() =>
    stringValue(initialConfig.repoPath),
  );
  const nameDiff =
    name === baseline.name
      ? []
      : [
          {
            field: "name",
            before: JSON.stringify(baseline.name),
            after: JSON.stringify(name),
          },
        ];
  const diff = [...nameDiff, ...configDiffRows(baseline.config, config)];
  const readOnly = service.type === "container";

  function setField(key: string, value: unknown) {
    setSaved(false);
    setConfig((current) => ({ ...current, [key]: value }));
  }

  function setNullable(key: string, value: string) {
    setField(key, value.trim().length === 0 ? null : value);
  }

  function setRestartKind(kind: GitConfig["restartKind"]) {
    const next = buildStructuredRestart(kind, {
      systemdUnit: typeof config.systemdUnit === "string" ? config.systemdUnit : null,
      composeProject: typeof config.composeProject === "string" ? config.composeProject : null,
      composeConfigFiles: linesValue(composeFilesText),
      composeWorkdir,
      customCommand: typeof config.restartCommand === "string" ? config.restartCommand : null,
    });
    setSaved(false);
    setConfig((current) => ({ ...current, ...next }));
  }

  function setSystemdUnit(value: string) {
    setSaved(false);
    setConfig((current) => ({
      ...current,
      ...buildStructuredRestart("systemd", {
        systemdUnit: value,
        isRoot: false,
      }),
    }));
  }

  function setComposeProject(value: string) {
    setSaved(false);
    setConfig((current) => ({
      ...current,
      ...buildStructuredRestart("compose", {
        composeProject: value,
        composeConfigFiles: linesValue(composeFilesText),
        composeWorkdir,
      }),
    }));
  }

  function setComposeFiles(value: string) {
    setSaved(false);
    setComposeFilesText(value);
    setConfig((current) => ({
      ...current,
      ...buildStructuredRestart("compose", {
        composeProject: typeof current.composeProject === "string" ? current.composeProject : null,
        composeConfigFiles: linesValue(value),
        composeWorkdir,
      }),
    }));
  }

  function setComposeWorkdir(value: string) {
    setSaved(false);
    setComposeWorkdirValue(value);
    setConfig((current) => ({
      ...current,
      ...buildStructuredRestart("compose", {
        composeProject: typeof current.composeProject === "string" ? current.composeProject : null,
        composeConfigFiles: linesValue(composeFilesText),
        composeWorkdir: value,
      }),
    }));
  }

  async function save() {
    setSaving(true);
    setErrorKey(null);
    setSaved(false);

    try {
      const response = await fetch(`/api/services/${service.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, config }),
      });

      if (!response.ok) {
        setErrorKey(await errorKeyFor(response, "serviceDetail.config.error"));
        return;
      }

      const body = (await response.json()) as { service: Service };
      const nextConfig = body.service.config as unknown as Record<string, unknown>;
      setName(body.service.name);
      setConfig(structuredClone(nextConfig));
      setBaseline({ name: body.service.name, config: structuredClone(nextConfig) });
      setSaved(true);
      onSaved?.(body.service);
      router.refresh();
    } catch {
      setErrorKey("serviceDetail.config.error");
    } finally {
      setSaving(false);
    }
  }

  if (readOnly) {
    return (
      <section className="space-y-3 rounded-xl border p-4">
        <div className="space-y-1">
          <h2 className="text-sm font-medium">{t("serviceDetail.config.title")}</h2>
          <p className="text-muted-foreground text-sm">{t("serviceDetail.config.readOnly")}</p>
        </div>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <Describe label={t("serviceDetail.config.container.containerName")}>
            {String(config.containerName ?? "—")}
          </Describe>
          <Describe label={t("serviceDetail.config.container.image")}>
            {String(config.image ?? "—")}
          </Describe>
        </dl>
        <p className="text-muted-foreground text-xs">{t("serviceDetail.config.readOnlyHint")}</p>
      </section>
    );
  }

  return (
    <section className="space-y-4 rounded-xl border p-4">
      <div className="space-y-1">
        <h2 className="text-sm font-medium">{t("serviceDetail.config.title")}</h2>
        <p className="text-muted-foreground text-sm">{t("serviceDetail.config.description")}</p>
      </div>

      <div className="space-y-1">
        <Label htmlFor="service-config-name">{t("serviceDetail.config.name")}</Label>
        <Input
          id="service-config-name"
          onChange={(event) => {
            setSaved(false);
            setName(event.target.value);
          }}
          value={name}
        />
        <p className="text-muted-foreground text-xs">{t("serviceDetail.config.nameHint")}</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {service.type === "compose" && renderComposeFields(config, setField, t)}
        {service.type === "git" && (
          <>
            <TextField
              id="service-config-git-repo"
              label={t("serviceDetail.config.git.repoPath")}
              onChange={(value) => setField("repoPath", value)}
              value={stringValue(config.repoPath)}
            />
            <TextField
              id="service-config-git-branch"
              label={t("serviceDetail.config.git.branch")}
              onChange={(value) => setNullable("branch", value)}
              value={stringValue(config.branch)}
            />
            <TextField
              id="service-config-git-remote"
              label={t("serviceDetail.config.git.remote")}
              onChange={(value) => setNullable("remote", value)}
              value={stringValue(config.remote)}
            />
            <TextField
              hint={t("serviceDetail.config.git.buildCommandHint")}
              id="service-config-git-build"
              label={t("serviceDetail.config.git.buildCommand")}
              onChange={(value) => setNullable("buildCommand", value)}
              value={stringValue(config.buildCommand)}
            />
            <div className="space-y-1">
              <Label htmlFor="service-config-git-restart-kind">
                {t("serviceDetail.config.git.restartKind")}
              </Label>
              <select
                className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
                id="service-config-git-restart-kind"
                onChange={(event) => setRestartKind(event.target.value as GitConfig["restartKind"])}
                value={stringValue(config.restartKind)}
              >
                <option value="">{t("serviceDetail.config.git.restartKindNone")}</option>
                <option value="systemd">{t("serviceDetail.config.git.restartKindSystemd")}</option>
                <option value="compose">{t("serviceDetail.config.git.restartKindCompose")}</option>
                <option value="custom">{t("serviceDetail.config.git.restartKindCustom")}</option>
              </select>
            </div>
            {config.restartKind === "systemd" && (
              <TextField
                id="service-config-git-unit"
                label={t("serviceDetail.config.git.systemdUnit")}
                onChange={setSystemdUnit}
                value={stringValue(config.systemdUnit)}
              />
            )}
            {config.restartKind === "compose" && (
              <>
                <TextField
                  id="service-config-git-compose-project"
                  label={t("serviceDetail.config.git.composeProject")}
                  onChange={setComposeProject}
                  value={stringValue(config.composeProject)}
                />
                <TextField
                  id="service-config-git-compose-workdir"
                  label={t("serviceDetail.config.compose.workdir")}
                  onChange={setComposeWorkdir}
                  value={composeWorkdir}
                />
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="service-config-git-compose-files">
                    {t("serviceDetail.config.compose.configFiles")}
                  </Label>
                  <Textarea
                    id="service-config-git-compose-files"
                    onChange={(event) => setComposeFiles(event.target.value)}
                    rows={3}
                    value={composeFilesText}
                  />
                  <p className="text-muted-foreground text-xs">
                    {t("serviceDetail.config.compose.configFilesHint")}
                  </p>
                </div>
              </>
            )}
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="service-config-git-restart">
                {t("serviceDetail.config.git.restartCommand")}
              </Label>
              <Input
                id="service-config-git-restart"
                onChange={(event) => setNullable("restartCommand", event.target.value)}
                value={stringValue(config.restartCommand)}
              />
              <p className="text-muted-foreground text-xs">
                {t("serviceDetail.config.git.restartCommandHint")}
              </p>
            </div>
          </>
        )}
        {service.type === "systemd" && (
          <>
            <TextField
              id="service-config-systemd-unit"
              label={t("serviceDetail.config.systemd.unit")}
              onChange={(value) => setField("unit", value)}
              value={stringValue(config.unit)}
            />
            <TextField
              id="service-config-systemd-repo"
              label={t("serviceDetail.config.systemd.repoPath")}
              onChange={(value) => setNullable("repoPath", value)}
              value={stringValue(config.repoPath)}
            />
            {isStandaloneSystemdConfig(config) && (
              <>
                <TextField
                  hint={t("serviceDetail.config.systemd.versionCommandHint")}
                  id="service-config-systemd-version"
                  label={t("serviceDetail.config.systemd.versionCommand")}
                  onChange={(value) => setNullable("versionCommand", value)}
                  placeholder="/opt/app/app --version"
                  value={stringValue(config.versionCommand)}
                />
                <TextField
                  hint={t("serviceDetail.config.systemd.latestVersionCommandHint")}
                  id="service-config-systemd-latest-version"
                  label={t("serviceDetail.config.systemd.latestVersionCommand")}
                  onChange={(value) => setNullable("latestVersionCommand", value)}
                  placeholder="cat /opt/app/latest-version"
                  value={stringValue(config.latestVersionCommand)}
                />
              </>
            )}
            <div className="sm:col-span-2">
              <TextField
                hint={t("serviceDetail.config.systemd.updateCommandHint")}
                id="service-config-systemd-update"
                label={t("serviceDetail.config.systemd.updateCommand")}
                onChange={(value) => setNullable("updateCommand", value)}
                placeholder="/opt/app/update.sh"
                value={stringValue(config.updateCommand)}
              />
              <p className="text-muted-foreground text-xs">
                {t("serviceDetail.config.systemd.privilegeHint")}
              </p>
            </div>
          </>
        )}
      </div>

      <section className="space-y-2">
        <h3 className="text-sm font-medium">{t("serviceDetail.config.diffTitle")}</h3>
        <p className="text-muted-foreground text-xs">{t("serviceDetail.config.generatedHint")}</p>
        {diff.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("serviceDetail.config.diffNone")}</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <caption className="sr-only">{t("serviceDetail.config.diffTitle")}</caption>
              <thead>
                <tr className="bg-muted/50 text-left">
                  <th className="p-2 font-medium">{t("serviceDetail.config.columns.field")}</th>
                  <th className="p-2 font-medium">{t("serviceDetail.config.columns.before")}</th>
                  <th className="p-2 font-medium">{t("serviceDetail.config.columns.after")}</th>
                </tr>
              </thead>
              <tbody>
                {diff.map((row) => (
                  <tr className="border-t" key={row.field}>
                    <th className="p-2 text-left font-mono text-xs font-normal">{row.field}</th>
                    <td className="max-w-64 overflow-x-auto p-2 font-mono text-xs">{row.before}</td>
                    <td className="max-w-64 overflow-x-auto p-2 font-mono text-xs">{row.after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {errorKey !== null && (
        <Alert aria-live="polite" variant="destructive">
          <AlertDescription>{t(errorKey)}</AlertDescription>
        </Alert>
      )}
      {saved && (
        <p aria-live="polite" className="text-sm">
          {t("serviceDetail.config.saved")}
        </p>
      )}

      <Button disabled={saving || diff.length === 0} onClick={save} type="button">
        {saving ? t("serviceDetail.config.saving") : t("serviceDetail.config.save")}
      </Button>
    </section>
  );
}

function renderComposeFields(
  config: Record<string, unknown>,
  setField: (key: string, value: unknown) => void,
  t: (key: string, vars?: Record<string, string | number>) => string,
) {
  return (
    <>
      <TextField
        id="service-config-compose-project"
        label={t("serviceDetail.config.compose.projectName")}
        onChange={(value) => setField("projectName", value)}
        value={stringValue(config.projectName)}
      />
      <TextField
        id="service-config-compose-workdir"
        label={t("serviceDetail.config.compose.workdir")}
        onChange={(value) => setField("workdir", value)}
        value={stringValue(config.workdir)}
      />
      <div className="space-y-1">
        <Label htmlFor="service-config-compose-files">
          {t("serviceDetail.config.compose.configFiles")}
        </Label>
        <Textarea
          id="service-config-compose-files"
          onChange={(event) =>
            setField(
              "configFiles",
              event.target.value
                .split(/\r?\n/)
                .map((value) => value.trim())
                .filter((value) => value.length > 0),
            )
          }
          rows={3}
          value={arrayValue(config.configFiles).join("\n")}
        />
        <p className="text-muted-foreground text-xs">
          {t("serviceDetail.config.compose.configFilesHint")}
        </p>
      </div>
      <div className="space-y-1">
        <Label htmlFor="service-config-compose-build">
          {t("serviceDetail.config.compose.buildServices")}
        </Label>
        <Input
          id="service-config-compose-build"
          onChange={(event) =>
            setField(
              "buildServices",
              event.target.value
                .split(",")
                .map((value) => value.trim())
                .filter((value) => value.length > 0),
            )
          }
          value={arrayValue(config.buildServices).join(", ")}
        />
        <p className="text-muted-foreground text-xs">
          {t("serviceDetail.config.compose.buildServicesHint")}
        </p>
      </div>
    </>
  );
}

function TextField({
  id,
  label,
  value,
  hint,
  placeholder,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  hint?: string;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        value={value}
      />
      {hint !== undefined && <p className="text-muted-foreground text-xs">{hint}</p>}
    </div>
  );
}

function Describe({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="font-mono text-xs">{children}</dd>
    </div>
  );
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function arrayValue(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function linesValue(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

async function errorKeyFor(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { code?: string } };
    return body.error?.code === undefined ? fallback : `errors.${body.error.code}`;
  } catch {
    return fallback;
  }
}
