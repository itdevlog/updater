# Updater Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Собрать self-hosted веб-дашборд, который находит сервисы на ~20 Debian/Ubuntu-серверах по SSH, проверяет доступные обновления и применяет выбранные обновления вручную с живыми логами и историей.

**Architecture:** Один процесс Next.js 16 (App Router) с встроенным воркером. SQLite хранит реестр, очередь задач, историю и настройки; `ssh2` выполняет команды; discovery/updater-модули изолируют типы сервисов; SSE отдаёт логи. Приложение всегда работает в одном экземпляре.

**Tech Stack:** Node.js 22, TypeScript strict, Next.js 16.4.6, React 19.3.1, Tailwind CSS 4.3.5, shadcn/ui, Drizzle ORM 0.45.4, better-sqlite3 13.2.0, ssh2 1.17.0, jose 6.2.18, zod 4.6.7, pino 10.4.0, nanoid 6.0.2, yaml 2.9.1, Vitest 5.1.2, Playwright 1.65.1.

**Spec:** `docs/superpowers/specs/2026-11-28-updater-dashboard-design.md` и обязательное уточнение `docs/superpowers/specs/2026-11-30-updater-hardening-design.md`. При расхождении приоритет имеет уточнение от 2026-11-30.

## Global Constraints

- Node.js 22.x, npm, `package-lock.json` коммитится; сборка — `npm run build`.
- Все идентификаторы — `nanoid(21)`; время — epoch milliseconds UTC; булевы значения в SQLite — `0/1`; JSON — `TEXT`.
- SQLite: WAL, `foreign_keys=ON`, миграции Drizzle применяются при старте; только один экземпляр приложения.
- Один администратор: `ADMIN_PASSWORD` ≥12 символов, `SESSION_SECRET` ≥32; JWT HS256 в cookie `updater_session`, HttpOnly, SameSite=Lax, срок 7 дней; rate limit 5 попыток/15 минут на IP.
- Все страницы и API требуют сессии, кроме `/login`, `POST /api/auth/login`, `GET /api/health`.
- SSH-ключи — только файлы в `KEYS_DIR`; в БД хранится имя файла; ключи не логируются; права без group/other; парольные фразы не поддерживаются.
- Host key — TOFU: без подтверждённого fingerprint задачи не подключаются; при несовпадении — `HOST_KEY_MISMATCH`, команды не выполняются.
- Автоматического применения и отката нет. `apply` разрешён только для `enabled`-сервисов; standalone-контейнеры — только мониторинг.
- Только Debian/Ubuntu (`apt`); SSH-пользователь — root или NOPASSWD sudo.
- Таймауты: scan 120 с, check 300 с, apply 1800 с, apt 3600 с. Лог задачи — не более 10 МБ, затем `[log truncated]`.
- Планировщик: интервал проверки по умолчанию 6 ч, глобальный параллелизм 3, детерминированный jitter по серверу.
- UI: только RU/EN, по умолчанию RU, язык в cookie `updater_locale`; сырые логи не переводятся.
- Деплой: Docker Compose, bind по умолчанию `127.0.0.1:3000`, целевой хост `192.168.1.110`; TLS — внешний reverse proxy.
- Каждая задача заканчивается зелёным тестом и отдельным коммитом. Фактические `git commit` выполняются исполнителем только после отдельного явного разрешения пользователя.
- Preview и apply используют один immutable command plan; stale snapshot завершается `PREVIEW_STALE` без мутирующих команд.
- Partial/failed discovery не вызывает mark-missing; `unknown` никогда не означает отсутствие обновлений.
- Queued apply можно отменить, running apply нельзя; retry apply требует нового preview. Terminal job state не перезаписывается.
- Первичный SSH probe получает только host key и не выполняет publickey auth; confirm повторно подключается с ожидаемым fingerprint.
- SQLite-транзакции не содержат I/O; логи буферизуются и ограничиваются по UTF-8 bytes; SSE имеет bounded buffers и восстановление по seq.
- Services/jobs используют server-side pagination; фильтры и вкладки сохраняются в URL; все новые UI-состояния доступны с клавиатуры и локализованы RU/EN.

## Review Focus

Эти пять классов ввода/отказов не покрываются «счастливым путём» и должны быть закреплены тестами в указанных задачах:

1. **Shell-метасимволы** в путях, именах проектов, юнитов, ветках и пользовательских командах не должны ломать команду или выполняться как чужая команда — Task 7, 10, 11, 14.
2. **Чужой/неподтверждённый SSH host key** не должен пропускать ни одной команды и не должен сохраняться автоматически — Task 7.
3. **Частично недоступный сервер** (нет Docker, registry недоступен, одна команда discovery упала) не должен превращать «неизвестно» в «обновлений нет» — Task 9, 10.
4. **Грязный/разошедшийся git и неудачная сборка** не должны приводить к `pull`/`restart`; после успешного `pull` и неудачной сборки UI обязан предупредить, что файлы уже обновлены — Task 11, 14.
5. **Sudo/apt lock, зависшая команда и переполнение лога** должны завершаться предсказуемой ошибкой/усечением, а не зависанием — Task 13, 16.

## File Structure

```text
package.json / package-lock.json / tsconfig.json / next.config.ts
postcss.config.mjs / eslint.config.mjs / .prettierrc.json
drizzle.config.ts / drizzle/                    # схема и SQL-миграции
Dockerfile / docker-compose.yml / .env.example
src/
  proxy.ts                                      # auth guard Next.js 16
  instrumentation.ts                            # запуск runtime
  app/
    layout.tsx / globals.css
    (auth)/login/page.tsx + login-form.tsx
    (dashboard)/
      layout.tsx                                # shell
      page.tsx                                  # обзор
      servers/page.tsx
      servers/[id]/page.tsx
      services/page.tsx                         # глобальный каталог сервисов
      services/[id]/page.tsx
      jobs/page.tsx
      jobs/[id]/page.tsx
      settings/page.tsx
    api/
      auth/login|logout/route.ts
      health/route.ts
      keys/route.ts
      servers/route.ts
      servers/probe/route.ts
      servers/[id]/route.ts
      servers/[id]/probe|confirm|scan|check|apt/check|apt/apply|apt/preview/route.ts
      servers/[id]/services|packages/route.ts
      servers/check-all/route.ts
      services/[id]/route.ts
      services/[id]/check|apply|preview|state/route.ts
      services/bulk/route.ts
      services/preview/route.ts
      jobs/route.ts
      jobs/[id]/route.ts
      jobs/[id]/cancel|retry|logs|logs/download/route.ts
      settings/route.ts
  components/
    ui/                                         # shadcn/ui
    layout/                                     # AppShell, Sidebar, Header, LocaleToggle, ThemeToggle
    providers.tsx
    servers/                                    # ServerTable, ServerFormDialog, FingerprintDialog, ServerHeader
    services/                                   # ServiceTable, ServiceConfigEditor, ServiceActions, ApplyConfirmDialog
    packages/PackageTable.tsx
    jobs/                                       # JobTable, JobLogViewer, JobStatusBadge
    dashboard/                                  # StatsCards, RecentJobs
  lib/
    errors.ts
    domain/{command,command-plan,service-config,service,types,job}.ts
    config/env.ts
    logger.ts
    utils.ts
    format.ts
    health.ts
    auth/{password,session,rate-limit,origin,require-session}.ts
    i18n/{config,server,client,actions}.ts(x)
    db/{schema,client,index,migrate}.ts
    db/repositories/{servers,services,checks,packages,jobs,logs,settings}.ts
    validation/{server,service,settings,job,auth}.ts
    api/{response,handler,client}.ts
    ssh/{types,client,fingerprint,keys,connection}.ts
    discovery/
      parsers/{os-release,compose,docker,systemd,git,apt}.ts
      {types,environment,compose,containers,systemd,git,strategy,candidates,persist,index}.ts
    updaters/{types,docker,compose,git,systemd,container,index}.ts
    apt/{types,parsers,check,apply}.ts
    jobs/{types,queue,worker,execute,log-writer,bus,scheduler,retention}.ts
    views/{overview,server-detail,services,service-detail,jobs}.ts
  messages/{ru,en}.json
tests/
  unit/ / integration/ / e2e/ / fixtures/ / helpers/
.github/workflows/ci.yml
README.md
```

## Task 1: Scaffold, Environment, Error Types, Health Stub

**Files:**
- Create: `package.json`, `tsconfig.json`, `next.config.ts`, `postcss.config.mjs`, `eslint.config.mjs`, `.prettierrc.json`, `.gitignore`, `.dockerignore`, `.env.example`
- Create: `src/app/layout.tsx`, `src/app/globals.css`, `src/app/(dashboard)/page.tsx`, `src/app/api/health/route.ts`
- Create: `src/lib/config/env.ts`, `src/lib/errors.ts`, `src/lib/logger.ts`, `src/lib/utils.ts`
- Create: `src/lib/domain/command.ts`, `src/lib/domain/command-plan.ts`
- Test: `tests/unit/config.test.ts`, `tests/unit/domain/command.test.ts`, `tests/unit/domain/command-plan.test.ts`, `vitest.config.ts`, `tests/setup.ts`

**Interfaces:**
- Produces: `loadEnv(source?: NodeJS.ProcessEnv): AppEnv`; `AppEnv` (`adminPassword`, `sessionSecret`, `databasePath`, `keysDir`, `timezone`, `cookieSecure`, `trustProxy=false`, `port`, `logLevel`, `migrationsDir`).
- Produces: `ErrorCode` union and `class UpdaterError extends Error { code: ErrorCode }`. Обязательные коды: `CONFIG_INVALID`, `VALIDATION_ERROR`, `UNAUTHORIZED`, `RATE_LIMITED`, `CSRF_REJECTED`, `NOT_FOUND`, `SSH_CONNECT_FAILED`, `SSH_AUTH_FAILED`, `HOST_KEY_UNCONFIRMED`, `HOST_KEY_MISMATCH`, `KEY_NOT_FOUND`, `KEY_PERMISSIONS`, `KEY_DECRYPT_FAILED`, `COMMAND_TIMEOUT`, `COMMAND_FAILED`, `GIT_DIRTY`, `GIT_DIVERGED`, `GIT_PULL_FAILED`, `BUILD_FAILED`, `RESTART_FAILED`, `COMPOSE_PULL_FAILED`, `COMPOSE_UP_FAILED`, `COMPOSE_CONFIG_FAILED`, `SUDO_REQUIRED`, `APT_LOCKED`, `APT_FAILED`, `SYSTEMD_RESTART_FAILED`, `APPLY_NOT_SUPPORTED`, `SERVICE_ENABLED`, `JOB_NOT_CANCELLABLE`, `PREVIEW_STALE`, `APPLY_RETRY_REQUIRES_PREVIEW`, `NOT_IMPLEMENTED`, `INTERNAL`.
- Produces: `createLogger(level: string): Logger` с redaction для cookies, Authorization, env, ключей и request bodies; SSH output считается чувствительным.
- Produces: `shellQuote(value: string): string`, `assertSafeAbsolutePath(value: string, field: string): string`.
- Produces: `CommandPlan = {version:1; steps:PlannedCommand[]}`, `PlannedCommand = {phase:"preflight"|"mutate"|"postcheck"; command:string; mutating:boolean; stopOnFailure:boolean; labelKey:string}`, `CommandPreview = {phase:"preflight"|"mutate"|"postcheck"; command:string; mutating:boolean; labelKey:string}`, `previewFromPlan(plan): CommandPreview[]`, `hashCommandPlan(plan): string` (64 lowercase hex; SHA-256 от UTF-8 canonical JSON: object keys рекурсивно сортируются, array order сохраняется, whitespace отсутствует).
- Produces: `GET /api/health` → `{status:"ok"}` (до Task 2 без проверки БД).

- [ ] **Step 1: Создать манифест и установить зависимости.**

`package.json` scripts: `dev`, `build`, `start`, `lint` (`eslint .`), `typecheck` (`tsc --noEmit`), `test` (`vitest run`), `test:e2e` (`playwright test`), `db:generate` (`drizzle-kit generate`), `format`, `format:check`.

Зависимости: `next@16.4.6`, `react@19.3.1`, `react-dom@19.3.1`, `drizzle-orm@0.45.4`, `better-sqlite3@13.2.0`, `ssh2@1.17.0`, `jose@6.2.18`, `zod@4.6.7`, `pino@10.4.0`, `nanoid@6.0.2`, `yaml@2.9.1`, `@tanstack/react-table@9.3.1`, `react-hook-form@7.92.0`, `@hookform/resolvers`, `next-themes`, `sonner`, `lucide-react`, `class-variance-authority`, `clsx`, `tailwind-merge`, `ansi_up`.
Dev: `typescript`, `@types/node`, `@types/react`, `@types/react-dom`, `@types/better-sqlite3`, `@types/ssh2`, `tailwindcss@4.3.5`, `@tailwindcss/postcss@4.3.5`, `eslint`, `eslint-config-next@16.4.6`, `prettier`, `prettier-plugin-tailwindcss`, `vitest@5.1.2`, `vite-tsconfig-paths`, `@playwright/test@1.65.1`, `drizzle-kit@0.31.11`, `tsx`, `shadcn@4.23.1`.

- [ ] **Step 2: Написать падающие тесты конфигурации и command-safety.**

```ts
import { describe, expect, it } from "vitest";
import { loadEnv } from "@/lib/config/env";

describe("loadEnv", () => {
  it("requires ADMIN_PASSWORD of at least 12 characters", () => {
    expect(() => loadEnv({ SESSION_SECRET: "s".repeat(32) })).toThrow(/ADMIN_PASSWORD/);
    expect(() => loadEnv({ ADMIN_PASSWORD: "short", SESSION_SECRET: "s".repeat(32) })).toThrow(/12/);
  });

  it("defaults and parses flags", () => {
    const env = loadEnv({ ADMIN_PASSWORD: "123456789012", SESSION_SECRET: "s".repeat(32), COOKIE_SECURE: "false" });
    expect(env.cookieSecure).toBe(false);
    expect(env.port).toBe(3000);
    expect(env.databasePath).toBe("/app/data/updater.db");
  });
});
```

`tests/unit/domain/command.test.ts` закрепляет: `shellQuote("a'b;$(id)") === "'a'\\''b;$(id)'"`; пустая строка → `''`; `/srv/app` допускается; `relative`, `/srv/../etc`, NUL и пустой путь отклоняются с `CONFIG_INVALID`; метасимволы остаются внутри одной shell-строки. `command-plan.test.ts` закрепляет стабильный hash при одинаковом plan, различие mutate/preflight команд и сохранение мутирующих команд в preview как отдельной явно помеченной группы (preview только отображает, не выполняет).

- [ ] **Step 3: Запустить тесты и убедиться, что они падают.**

Run: `npx vitest run tests/unit/config.test.ts tests/unit/domain/command.test.ts tests/unit/domain/command-plan.test.ts`
Expected: FAIL — modules `@/lib/config/env` and `@/lib/domain/command` not found.

- [ ] **Step 4: Реализовать конфиг, ошибки, логгер, command-safety, layout и health.**

`shellQuote` использует POSIX single-quote escaping. `assertSafeAbsolutePath` требует абсолютный нормализованный путь без NUL и `..` segments. Логгер получает только structured metadata, не request bodies или секреты; процесс устанавливает `umask 077`.

`next.config.ts`: `output: "standalone"`, `poweredByHeader: false`, `serverExternalPackages: ["better-sqlite3", "ssh2"]`, security headers (`CSP` с `'unsafe-inline'` для Next bootstrap и `connect-src 'self'` для API/SSE, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`). `DATABASE_PATH`/`KEYS_DIR` — абсолютные пути; `COOKIE_SECURE` парсится строго как `true/false`; `PORT` 1–65535; `LOG_LEVEL` из pino.

`/api/health` должен иметь `export const dynamic = "force-dynamic"` и возвращать `{status:"ok"}`. Проверка БД будет добавлена в Task 2.

- [ ] **Step 5: Проверить тест и сборку.**

Run: `npx vitest run tests/unit/config.test.ts tests/unit/domain/command.test.ts tests/unit/domain/command-plan.test.ts && npm run build`
Expected: PASS; Next.js build succeeds.

- [ ] **Step 6: Commit.**

```bash
git add package.json package-lock.json tsconfig.json next.config.ts postcss.config.mjs eslint.config.mjs .prettierrc.json .gitignore .dockerignore .env.example src tests vitest.config.ts
git commit -m "chore: scaffold Next.js app, env config, and health endpoint"
```

---

## Task 2: Database Schema, Migrations, Server and Settings Repositories

**Files:**
- Create: `src/lib/db/schema.ts`, `client.ts`, `index.ts`, `migrate.ts`
- Create: `src/lib/db/repositories/servers.ts`, `settings.ts`
- Create: `src/lib/domain/settings.ts` (если нужен отдельный тип; иначе тип в `repositories/settings.ts`)
- Create: `drizzle.config.ts`, `drizzle/0000_*.sql`, `drizzle/meta/*`
- Modify: `src/app/api/health/route.ts`
- Create: `src/lib/health.ts`
- Test: `tests/helpers/db.ts`, `tests/integration/db/servers.test.ts`, `tests/integration/db/settings.test.ts`

**Interfaces:**
- Produces: `createDb(filename: string): Database`; `getDb(): Database`; `migrateDatabase(db, folder): void`; `Database`.
- Produces: `servers` table with all fields из спецификации **плюс** `lastCheckAt`, `lastAptCheckAt`, `lastSuccessfulCheckAt` (`INTEGER NULL`). Первые два — попытки; `lastSuccessfulCheckAt` и `packagesCheckedAt` — только успехи.
- Produces: `services.previousState TEXT NULL`; `jobs.cancelRequestedAt INTEGER NULL`, `jobs.payload TEXT NULL`, `jobs.result TEXT NULL`.
- Produces: `createServer(db, input: NewServerInput): ServerRow`, `getServer(db, id)`, `listServers(db)`, `updateServer(db, id, patch)`, `setServerFingerprint(db, id, fingerprint)`, `updateServerDiscovery(db, id, info)`, `updateServerStatus(db, id, {status, lastSeenAt?, lastError?})`, `setServerCheckTimes(db, id, {lastCheckAt?, lastAptCheckAt?, lastSuccessfulCheckAt?})`, `deleteServer(db, id)`.
- Produces: `getSettings(db): Settings`, `updateSettings(db, patch: Partial<Settings>): Settings`, `settingsSchema`, `DEFAULT_SETTINGS`.
- Produces: `checkHealth(db): {status:"ok"}`.

- [ ] **Step 1: Написать падающий integration-тест БД.**

```ts
const db = createTestDb();
const input = { name: "vps-1", host: "192.0.2.10", username: "root", keyFile: "id_ed25519", hostKeyFingerprint: "SHA256:abc", tags: ["prod"] };
const server = createServer(db, input);
expect(getServer(db, server.id)?.name).toBe("vps-1");
expect(() => createServer(db, input)).toThrow();
expect(getSettings(db).globalConcurrency).toBe(3);
expect(updateSettings(db, { globalConcurrency: 5 }).globalConcurrency).toBe(5);
expect(checkHealth(db)).toEqual({ status: "ok" });
expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
expect(db.pragma("busy_timeout", { simple: true })).toBeGreaterThan(0);
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/integration/db/servers.test.ts tests/integration/db/settings.test.ts`  
Expected: FAIL — missing schema/repositories.

- [ ] **Step 3: Реализовать схему и репозитории.**

Все таблицы из spec 6.1–6.8. `servers` — `UNIQUE(host, port, username)`; `services` — `UNIQUE(serverId, type, identifier)`, FK cascade; `jobs.serviceId` — `ON DELETE SET NULL`; `job_logs`/`package_updates` — составные PK; индексы из spec. `settings` хранит JSON-строки, `getSettings` мержит `DEFAULT_SETTINGS` и валидирует `settingsSchema`.

`tests/helpers/db.ts`: по умолчанию создаёт `better-sqlite3(":memory:")`, включает `foreign_keys` и `busy_timeout=5000`, применяет `migrate` из `drizzle/`; WAL-проверка выше выполняется отдельно на временном файловом DB, поскольку `:memory:` не использует WAL. `migrateDatabase` использовать и в runtime до запуска worker/scheduler.

`health.ts`: `db.run(sql\`select 1\`)`; ошибка → 503.

- [ ] **Step 4: Сгенерировать миграцию и проверить.**

Run: `npm run db:generate && npx vitest run tests/integration/db`  
Expected: PASS; в `drizzle/` появился SQL и journal.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/db src/lib/domain src/lib/health.ts src/app/api/health/route.ts drizzle drizzle.config.ts tests
git commit -m "feat: add SQLite schema, migrations, server and settings repositories"
```

---

## Task 3: Service Configs, Services, Checks and Packages Repositories

**Files:**
- Create: `src/lib/domain/service-config.ts`, `src/lib/domain/service.ts`, `src/lib/domain/types.ts`
- Create: `src/lib/db/repositories/services.ts`, `checks.ts`, `packages.ts`
- Test: `tests/unit/domain/service-config.test.ts`, `tests/integration/db/services.test.ts`, `tests/integration/db/packages.test.ts`

**Interfaces:**
- Produces: `ComposeConfig`, `GitConfig`, `SystemdConfig`, `ContainerConfig`, `ServiceConfig`, `serviceConfigSchema(type)`, `parseServiceConfig(type, value)`.
- Produces: `Service` — discriminated union по `type`, где `config` уже распарсен; `ServiceRow = InferSelectModel<typeof services>`; `hydrateService(row): Service`.
- Produces: `ServiceCandidate` (domain-кандидат для scan и upsert) и `CheckResult` (`status`, `currentVersion`, `availableVersion`, `updateAvailable`, `details`, `errorCode?`, `errorMessage?`).
- Produces: `listServicesByServer(db, serverId, filter?)`, `getService(db, id): Service`, `getServiceRow`, `upsertDiscoveredService(db, serverId, candidate, now): {service: Service; created: boolean}`, `markMissingServices(db, serverId, coverage: Partial<Record<ServiceType, Set<string>>>, now): number`, `updateServiceConfig(db, id, config)`, `setServiceState(db, id, state)`, `updateServiceCheck(db, serviceId, result: CheckResult, checkedAt)`, `deleteServiceIfNotEnabled(db, id)`, `listEnabledServices(db, serverId)`. Ключ coverage — авторитетно покрытый тип; значение — seen identifiers.
- Produces: `insertServiceCheck`, `listServiceChecks`, `deleteServiceChecksBefore`.
- Produces: `replacePackageUpdates(db, serverId, rows, checkedAt)`, `listPackageUpdates(db, serverId)`, `updatePackageCheckTimes(db, serverId, {packagesCheckedAt, lastAptCheckAt})`.
- Consumes: `assertSafeAbsolutePath`, `shellQuote` из Task 1.

- [ ] **Step 1: Написать падающие тесты конфигурации и upsert.**

```ts
const compose: ServiceCandidate = {
  type: "compose", name: "demo", identifier: "demo", path: "/srv/demo",
  config: { projectName: "demo", configFiles: ["/srv/demo/compose.yml"], workdir: "/srv/demo", buildServices: ["api"] },
};
const first = upsertDiscoveredService(db, server.id, compose, 1000);
expect(first.created).toBe(true);
updateServiceConfig(db, first.service.id, { ...compose.config, buildServices: ["api", "worker"] });
setServiceState(db, first.service.id, "enabled");
const again = upsertDiscoveredService(db, server.id, { ...compose, path: "/srv/demo-2" }, 2000);
expect(again.created).toBe(false);
expect(again.service.path).toBe("/srv/demo-2");
expect(again.service.config.buildServices).toEqual(["api", "worker"]);
expect(() => parseServiceConfig("compose", { workdir: "relative" })).toThrow(/CONFIG_INVALID/);
markMissingServices(db, server.id, { compose: new Set(["demo"]) }, 3000);
expect(getService(db, first.service.id).state).toBe("enabled");
const disappeared = upsertDiscoveredService(db, server.id, compose, 4000).service;
setServiceState(db, disappeared.id, "enabled");
markMissingServices(db, server.id, { compose: new Set() }, 5000);
expect(getService(db, disappeared.id).previousState).toBe("enabled");
const restored = upsertDiscoveredService(db, server.id, compose, 6000).service;
expect(restored.state).toBe("enabled");
expect(restored.previousState).toBeNull();
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/domain/service-config.test.ts tests/integration/db/services.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать схемы и репозитории.**

`assertSafeAbsolutePath` требует `path.isAbsolute`, отсутствие `\0`, и нормализованный путь без `..`; `shellQuote` — POSIX single-quote escaping. `ComposeConfig.configFiles` — минимум 1 абсолютный путь; `GitConfig.repoPath` — абсолютный; `SystemdConfig.unit` — непустой; `ContainerConfig` — оба поля непустые.

`upsertDiscoveredService`:
- новый → `state='discovered'`;
- существующий `discovered` → обновить `path` и предложенный `config`;
- `missing` → восстановить `previousState ?? "discovered"`, очистить `previousState`, обновить `path`; config обновлять только если восстановленное состояние `discovered`;
- `enabled`/`disabled`/`ignored` → обновить только `path`, пользовательские `name` и `config` не трогать;
- `markMissingServices` обрабатывает только типы, присутствующие в coverage; переводит `discovered`/`enabled`/`disabled` в `missing`, сохраняет `previousState` один раз, `ignored` не трогает. Повторный missing не перезаписывает previousState.

`updateServiceCheck` в одной транзакции обновляет `services` и вставляет `service_checks`.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/domain tests/integration/db`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/domain src/lib/db/repositories tests
git commit -m "feat: add service configs and service/check/package repositories"
```

---

## Task 4: Jobs, Logs and Queue Claiming

**Files:**
- Create: `src/lib/domain/job.ts`
- Create: `src/lib/db/repositories/jobs.ts`, `logs.ts`
- Create: `src/lib/jobs/types.ts`, `queue.ts`
- Test: `tests/integration/db/jobs.test.ts`, `tests/integration/jobs/queue.test.ts`

**Interfaces:**
- Produces: `enqueueJob(db, input: CreateJobInput): {outcome:"created"|"duplicate"; job: JobRow}`, `createBatch(db, inputs): {batchId: string; items: EnqueueResult[]}`, `getJob`, `listJobs(db, filter: {status?; kind?; serverId?; batchId?}, page: {page:number; pageSize:50|100}): {rows: JobRow[]; total: number}`.
- Produces: `claimNextJob(db, {activeServers, now}): JobRow | null`, `finishJob(db, id, {status, finishedAt, errorCode?, errorMessage?, result?}): boolean`, `recoverRunningJobs(db, now): number`, `hasActiveJobForService`, `hasActiveJobForServer`, `cancelQueuedJob`, `requestRunningCancellation(db, id, now): boolean`, `countRunningJobs`.
- Produces: `appendJobLog(db, jobId, entry): number` (seq), `listJobLogsAfter(db, jobId, afterSeq, limit)`, `getMaxLogSeq`, `getJobLogText(db, jobId): string`, `deleteJobLogsBefore(db, before, {batchSize:500, maxBatches:10})`, `deleteJobsBefore` с теми же batch limits.
- Produces: `CreateJobInput` (`kind`, `serverId`, `serviceId?`, `batchId?`, `createdBy?`, `payload?: JobPayload`) и discriminated `JobPayload`; apply payload = `{serviceUpdatedAt:number; configSnapshot:ServiceConfig; commandPlan:CommandPlan; commandPlanHash:string}`; apt_apply payload = `{commandPlan:CommandPlan; commandPlanHash:string}`. `JobResult` включает optional `phase`, `remoteChange:"none"|"possible"|"confirmed"`, `items`, `warnings`, `recheck`.

- [ ] **Step 1: Написать падающий тест очереди.**

```ts
const a = enqueueJob(db, { kind: "check", serverId: s1.id, createdBy: "user" }).job;
const duplicate = enqueueJob(db, { kind: "check", serverId: s1.id, createdBy: "user" });
const c = enqueueJob(db, { kind: "check", serverId: s2.id, createdBy: "user" }).job;
expect(duplicate).toEqual({ outcome: "duplicate", job: a });
expect(claimNextJob(db, { activeServers: new Set(), now: 1 })?.id).toBe(a.id);
expect(claimNextJob(db, { activeServers: new Set([s1.id]), now: 2 })?.id).toBe(c.id);
expect(finishJob(db, a.id, { status: "succeeded", finishedAt: 3 })).toBe(true);
expect(finishJob(db, a.id, { status: "failed", finishedAt: 4 })).toBe(false);
expect(getJob(db, a.id)?.status).toBe("succeeded");
expect(recoverRunningJobs(db, 4)).toBe(1);
expect(getJob(db, c.id)?.status).toBe("interrupted");

const apply = enqueueJob(db, { kind: "apply", serverId: s2.id, serviceId: service.id, payload: applyPayload }).job;
expect(cancelQueuedJob(db, apply.id, 5)).toBe(true);
expect(getJob(db, apply.id)?.status).toBe("cancelled");
const readOnly = enqueueJob(db, { kind: "check", serverId: s2.id, serviceId: service.id }).job;
expect(claimNextJob(db, { activeServers: new Set(), now: 6 })?.id).toBe(readOnly.id);
expect(requestRunningCancellation(db, readOnly.id, 7)).toBe(true);
expect(getJob(db, readOnly.id)?.cancelRequestedAt).toBe(7);
expect(finishJob(db, readOnly.id, { status: "cancelled", finishedAt: 8 })).toBe(true);
expect(finishJob(db, readOnly.id, { status: "succeeded", finishedAt: 9 })).toBe(false);
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/integration/jobs/queue.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать очередь и логи.**

`enqueueJob` выполняет dedup и insert в одной короткой транзакции: equivalent active check (service/server-wide), active apply сервиса и конфликтующие server-wide операции возвращают duplicate. `createBatch` создаёт один `batchId`, но сохраняет per-item outcome.

`claimNextJob` — короткая транзакция: выбрать `queued` по `createdAt,id`, пропустить серверы из `activeServers` и серверы с running-задачей, атомарно `UPDATE ... WHERE status='queued'`. `finishJob` использует `UPDATE ... WHERE id=? AND status='running'`; cancelled terminal не перезаписывается. `recoverRunningJobs`: running → interrupted. `cancelQueuedJob` атомарен для любого kind, включая apply; `requestRunningCancellation` запрещён для apply/apt_apply и ставит cancelRequestedAt для остальных. `appendJobLog` сам вычисляет seq=max+1 в короткой транзакции и увеличивает jobs.logBytes. Дополнительные race-тесты: cancel-vs-claim, finish-vs-cancel, concurrent claim одного job и отсутствие двух running на сервере.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/integration/db/jobs.test.ts tests/integration/jobs/queue.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/domain/job.ts src/lib/db/repositories/jobs.ts src/lib/db/repositories/logs.ts src/lib/jobs tests
git commit -m "feat: add job queue, batch creation, recovery, and log persistence"
```

---

## Task 5: Authentication, Login/Logout, Proxy and Login Page

**Files:**
- Create: `src/lib/auth/password.ts`, `session.ts`, `rate-limit.ts`, `origin.ts`, `require-session.ts`
- Create: `src/lib/api/response.ts`, `src/lib/api/handler.ts`
- Create: `src/app/api/auth/login/route.ts`, `logout/route.ts`
- Create: `src/app/(auth)/login/page.tsx`, `login-form.tsx`
- Create: `src/proxy.ts`
- Test: `tests/unit/auth/password.test.ts`, `session.test.ts`, `rate-limit.test.ts`, `origin.test.ts`

**Interfaces:**
- Produces: `verifyPassword(input, expected): boolean` (SHA-256 + `timingSafeEqual`), `createSessionToken(secret): Promise<string>`, `verifySessionToken(token, secret): Promise<boolean>`, `SESSION_COOKIE = "updater_session"`, `sessionCookieOptions(secure)`. JWT: alg=HS256, issuer=`updater`, audience=`updater-admin`, exp=7d.
- Produces: `class LoginRateLimiter { isBlocked(ip): boolean; recordFailure(ip): void; reset(ip): void }` с cleanup по window и cap 10_000 buckets.
- Produces: `assertSameOrigin(request: Request): void`, `requireSession(request): Promise<void>`, `getClientIp(request, trustProxy): string`.
- Produces: `jsonOk`, `jsonError(code, message, status)`, `toErrorResponse(error)`, `apiHandler({body?, query?, params?, mutation?, rateLimit?}, handler)` — общий session + Origin + zod + error mapping wrapper для всех закрытых routes.
- Produces: `POST /api/auth/login` (`{password}`), `POST /api/auth/logout`.

- [ ] **Step 1: Написать падающие тесты.**

```ts
expect(verifyPassword("correct horse", "correct horse")).toBe(true);
expect(verifyPassword("wrong", "correct horse")).toBe(false);
const token = await createSessionToken("s".repeat(32));
expect(await verifySessionToken(token, "s".repeat(32))).toBe(true);
expect(await verifySessionToken(token, "x".repeat(32))).toBe(false);

const limiter = new LoginRateLimiter(5, 15 * 60_000, () => now);
for (let i = 0; i < 5; i++) limiter.recordFailure("1.2.3.4");
expect(limiter.isBlocked("1.2.3.4")).toBe(true);
expect(() => assertSameOrigin(new Request("http://updater.local/api/x", { method: "POST", headers: { origin: "http://evil.local" } }))).toThrow(/CSRF/);
expect(() => assertSameOrigin(new Request("https://updater.local/api/x", { method: "POST", headers: { origin: "http://updater.local" } }))).toThrow(/CSRF/);
expect(getClientIp(new Request("http://local", { headers: { "x-forwarded-for": "spoofed, 203.0.113.8" } }), false)).toBe("local");
expect(getClientIp(new Request("http://local", { headers: { "x-forwarded-for": "spoofed, 203.0.113.8" } }), true)).toBe("203.0.113.8");
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/auth`  
Expected: FAIL.

- [ ] **Step 3: Реализовать auth.**

Login: JSON `{password}`; при `TRUST_PROXY=false` (default) XFF игнорируется и используется `"local"`; при `TRUST_PROXY=true` для одного доверенного reverse proxy используется последний валидный XFF address. При блокировке — 429; неверный пароль — 401 и `recordFailure`; успех — cookie + `{ok:true}` и reset. Logout — удалить cookie. Добавить `TRUST_PROXY` в AppEnv и `.env.example`. Probe/check-all/bulk получают отдельный limiter 20 mutations/минуту на администратора/IP через общий wrapper.

`proxy.ts` (Next.js 16, не `middleware.ts`): matcher `/((?!_next/static|_next/image|favicon.ico).*)`; публичные `/login`, `/api/auth/login`, `/api/health`; для API без сессии — 401 JSON, для страниц — redirect `/login?next=<path>`. JWT проверяется через `jose` (Edge-compatible).

`assertSameOrigin`: для `POST/PUT/PATCH/DELETE` требовать один валидный `Origin`; сравнивать `new URL(origin).origin` с scheme+host запроса (scheme доверенного proxy учитывается только при `TRUST_PROXY=true`); иначе `UpdaterError("CSRF_REJECTED")`. `verifySessionToken` передаёт jose explicit algorithms/issuer/audience и проверяет exp. Все последующие protected API routes обязаны использовать `apiHandler`.

Страница login на этом шаге использует временные русские подписи; Task 6 переносит их в `messages` и добавляет EN.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/auth && npm run build`  
Expected: PASS; build succeeds.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/auth src/lib/api/response.ts src/app/api/auth src/app/'(auth)' src/proxy.ts tests
git commit -m "feat: add password auth, JWT session, rate limit, and route guard"
```

---

## Task 6: i18n, shadcn Shell, Theme and Dashboard Placeholder

**Files:**
- Create: `src/messages/ru.json`, `en.json`
- Create: `src/lib/i18n/config.ts`, `server.ts`, `client.tsx`, `actions.ts`
- Create: `src/components/providers.tsx`
- Create: `src/components/layout/AppShell.tsx`, `Sidebar.tsx`, `Header.tsx`, `LocaleToggle.tsx`, `ThemeToggle.tsx`
- Modify: `src/app/layout.tsx`, `src/app/(auth)/login/login-form.tsx`
- Create: `src/app/(dashboard)/layout.tsx`; Modify: `src/app/(dashboard)/page.tsx`
- Create: `src/app/(dashboard)/servers/page.tsx`, `jobs/page.tsx`, `settings/page.tsx` (placeholders)
- Test: `tests/unit/i18n/dictionary.test.ts`, `tests/unit/i18n/t.test.ts`

**Interfaces:**
- Produces: `type Locale = "ru" | "en"`, `LOCALE_COOKIE = "updater_locale"`, `getLocale(db): Promise<Locale>`, `getMessages(locale)`, `t(locale, key, vars?): string`.
- Produces: `I18nProvider`, `useI18n(): {locale, t}`, `setLocaleAction(locale)`.
- Produces: `AppShell`, `Sidebar`, `Header`, `LocaleToggle`, `ThemeToggle`.

- [ ] **Step 1: Написать падающий тест словарей.**

```ts
expect(flattenKeys(en).sort()).toEqual(flattenKeys(ru).sort());
expect(t("ru", "jobs.count", { count: 2 })).toBe("2 задания");
expect(t("ru", "jobs.count", { count: 5 })).toBe("5 заданий");
expect(t("ru", "jobs.count", { count: 21 })).toBe("21 задание");
expect(t("en", "jobs.count", { count: 1 })).toBe("1 job");
expect(t("en", "jobs.count", { count: 2 })).toBe("2 jobs");
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/i18n`  
Expected: FAIL.

- [ ] **Step 3: Реализовать i18n и shell.**

Словари — плоские ключи (`nav.overview`, `nav.services`, `servers.add`, `jobs.count`, `errors.GIT_DIRTY`, ...). `t` поддерживает `{name}`; plural keys (`zero/one/few/many/other`) выбираются через `Intl.PluralRules(locale)`, даты — `Intl.DateTimeFormat` с настроенными locale/timezone. `getLocale` читает cookie, иначе `getSettings(db).locale`, иначе `ru`. Sidebar содержит «Сервисы» между «Серверы» и «Задания».

Установить shadcn: `npx shadcn@4.23.1 init -d`, затем `npx shadcn@4.23.1 add button card input label table badge dialog dropdown-menu select tabs textarea checkbox alert separator skeleton sonner`. Подключить `next-themes` и `sonner` в `providers.tsx`. `lang` в `<html>` берётся из locale. Перенести все подписи login из Task 5 в `messages/ru.json` и `en.json`; login-форма берёт их через `useI18n`.

`src/app/layout.tsx`, `src/app/(dashboard)/layout.tsx` и dashboard-страницы помечаются `export const dynamic = "force-dynamic"`: они читают env/БД/cookie, и без этого `next build` попытается выполнить `getLocale` статически.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/i18n && npm run build`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/messages src/lib/i18n src/components src/app/'(dashboard)' package.json package-lock.json components.json
git commit -m "feat: add RU/EN i18n, theme, and dashboard shell"
```

---

## Task 7: SSH Executor, Host Key TOFU, Key Files

**Files:**
- Create: `src/lib/ssh/types.ts`, `client.ts`, `connection.ts`, `fingerprint.ts`, `keys.ts`
- Test: `tests/unit/ssh/fingerprint.test.ts`, `keys.test.ts`, `tests/integration/ssh/client.test.ts`, `tests/helpers/ssh-server.ts`

**Interfaces:**
- Produces: `RemoteExecutor` (`exec(command, opts?): Promise<ExecResult>`, `stream(command, sink, opts?): Promise<ExecResult>`, `readFile(path, maxBytes?): Promise<string>`, `isRoot: boolean`, `close(): void`), `ExecResult` (`stdout`, `stderr`, `code`), `ExecOptions` (`timeoutMs?`, `maxBytes?`), `ExecContext` (`{executor, isRoot, arch, log, timeoutMs, signal: AbortSignal}`), `LogSink` (`info`, `stdout`, `stderr`, `command`).
- Produces: `connectServer(server: ServerConnectionInput & {hostKeyFingerprint: string}, deps: {keysDir: string; connectTimeoutMs?: number}, signal?: AbortSignal): Promise<{executor: RemoteExecutor; fingerprint: string}>`.
- Produces: `probeServer(input: {host:string; port:number; username:string}, deps?: {connectTimeoutMs?: number}, signal?: AbortSignal): Promise<{fingerprint: string}>` — получает host key во время handshake, не читает private key, не выполняет publickey auth/commands и ничего не сохраняет.
- Produces: `fingerprintFromKey(key: Buffer): string` → `SHA256:<base64 без =>`.
- Produces: `listKeyFiles(keysDir): KeyFile[]`, `resolveKeyPath(keysDir, keyFile): string`.

- [ ] **Step 1: Написать падающие тесты SSH и ключей.**

```ts
const server = await startMockSshServer({ handler: () => ({ stdout: "ok\n", code: 0 }) });
expect(fingerprintFromKey(server.hostKey)).toMatch(/^SHA256:/);
const conn = await connectServer({ ...input, port: server.port, hostKeyFingerprint: server.fingerprint }, { keysDir });
expect((await conn.executor.exec("printf ok")).stdout).toBe("ok");
await expect(connectServer({ ...input, port: server.port, hostKeyFingerprint: "SHA256:wrong" }, { keysDir }))
  .rejects.toMatchObject({ code: "HOST_KEY_MISMATCH" });
expect(() => resolveKeyPath(keysDir, "../outside")).toThrow(/KEY_NOT_FOUND/);
const probeTarget = await startMockSshServer({ handler: () => ({ stdout: "unexpected", code: 0 }) });
const probed = await probeServer({ host: "127.0.0.1", port: probeTarget.port, username: "root" });
expect(probed.fingerprint).toBe(probeTarget.fingerprint);
expect(probeTarget.authAttempts).toBe(0);
expect(probeTarget.commands).toEqual([]);
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/ssh tests/integration/ssh`  
Expected: FAIL.

- [ ] **Step 3: Реализовать SSH-слой.**

`connectServer`: `ssh2.Client`, `hostVerifier` сравнивает fingerprint, `privateKey` читается из `resolveKeyPath`; ключ с парольной фразой → `KEY_DECRYPT_FAILED`; `readyTimeout`; после `ready` выполнить `id -u` и установить `isRoot`. `exec`/`stream` запускают команду через `bash -lc <shellQuote(command)>`, пишут stdout/stderr в `LogSink` (для stream), ограничивают вывод, таймаут → `COMMAND_TIMEOUT`, закрывают канал. `readFile` — SFTP с лимитом.

`resolveKeyPath`: `realpath`, путь внутри `KEYS_DIR`, обычный файл; отсутствие/выход за `KEYS_DIR` → `KEY_NOT_FOUND`, небезопасные права → `KEY_PERMISSIONS`. `probeServer` не получает `keysDir` и не передаёт `privateKey`: hostVerifier захватывает fingerprint во время handshake, probe завершается до publickey authentication. Mock server считает authAttempts/commands и позволяет сменить host key между probe и confirm.

`connectServer` задаёт bounded keepalive, ready/connect timeout, exec и общий job timeout. Для read-only допустим один reconnect только до отправки команды; apply reconnect/re-exec запрещён. close/error/timeout/abort завершают операцию один раз; stdout/stderr/SFTP byte limits действуют и при обрыве. Disconnect после отправки apply команды возвращает `remoteChange:"possible"` через apply executor, а не повторяет команду.

`tests/helpers/ssh-server.ts`: `ssh2.Server` с ed25519 host key, принимает publickey, отвечает по `handler(command, stream)`; экспортирует `port`, `hostKey`, `fingerprint`, `authAttempts`, `commands`, `close`. Integration cases дополнительно проверяют timeout, stdout/stderr/SFTP limits, abort/close/error single-settlement и отсутствие auth/exec при mismatch.

- [ ] **Step 4: Проверить, включая таймаут и чужой ключ.**

Run: `npx vitest run tests/unit/ssh tests/integration/ssh`  
Expected: PASS; тесты на `HOST_KEY_MISMATCH`, `COMMAND_TIMEOUT`, path traversal и права ключа зелёные.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/ssh src/lib/domain/command.ts tests
git commit -m "feat: add SSH executor with TOFU host key and safe key files"
```

---

## Task 8: Discovery Parsers and Git Strategy Inference

**Files:**
- Create: `src/lib/discovery/types.ts`
- Create: `src/lib/discovery/parsers/os-release.ts`, `compose.ts`, `docker.ts`, `systemd.ts`, `git.ts`, `apt.ts`
- Create: `src/lib/discovery/strategy.ts`
- Test: `tests/fixtures/*`, `tests/unit/discovery/parsers.test.ts`, `tests/unit/discovery/strategy.test.ts`

**Interfaces:**
- Produces: `parseOsRelease(text)`, `parseComposeLs(json)`, `parseComposeConfig(json)`, `parseDockerPs(lines)`, `parseSystemctlUnits(text)`, `parseSystemctlShow(text)`, `parseGitStatus(text)`, `parseGitRevList(text)`, `parseGitLog(text)`, `parseAptSimulation(text)`, `parseDockerRepoDigests(json)`, `parseDockerManifest(json, arch)`.
- Consumes: `ServiceCandidate` из Task 3.
- Produces: `ScanResult = {candidates; coverage: Partial<Record<ServiceType,{status:"complete"|"partial"|"failed"; roots?:string[]}>>; warnings}`, `FileProbe` (`exists`, `read`), `inferGitConfig(probe, repo, restartTarget): Promise<GitConfig>`, `buildComposeRestartCommand(config): string`.
- Produces pure parser result types (`ComposeProjectInfo`, `ContainerInfo`, `SystemdUnitInfo`, `GitRepoInfo`, `PackageUpdateInfo`).

- [ ] **Step 1: Написать падающие тесты парсеров.**

```ts
expect(parseOsRelease('NAME="Ubuntu"\nVERSION="24.04 LTS"')).toEqual({ name: "Ubuntu", version: "24.04 LTS" });
expect(parseGitRevList("0\t3\n")).toEqual({ ahead: 0, behind: 3 });
expect(parseAptSimulation("Inst curl [8.5.0] (8.6.0 Debian:12.5/stable [amd64])"))
  .toEqual([{ package: "curl", currentVersion: "8.5.0", newVersion: "8.6.0", isSecurity: false }]);
expect(parseDockerManifest(fixtureMultiArch, "amd64")?.digest).toBe("sha256:amd64digest");
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/discovery`  
Expected: FAIL.

- [ ] **Step 3: Реализовать парсеры и inference.**

`inferGitConfig` по приоритету: compose → `package.json` → `Makefile` → `go.mod` → `pyproject.toml`. Для `package.json` читать `scripts.build`; lock-файл меняет `npm ci`/`npm install`. `restartTarget` — `systemd`/`compose`/`custom`; генерировать `restartCommand` с `shellQuote` (для systemd — с `sudo -n`, если `isRoot=false`).

Мульти-арх manifest: если массив — искать `Descriptor.platform.architecture === arch`; иначе использовать `Descriptor.digest`/`digest`. Неизвестная платформа → `null`.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/discovery`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/discovery tests/fixtures tests/unit/discovery
git commit -m "feat: add discovery parsers and git strategy inference"
```

---

## Task 9: Discovery Orchestration, Deduplication and Scan Persistence

**Files:**
- Create: `src/lib/discovery/environment.ts`, `compose.ts`, `containers.ts`, `systemd.ts`, `git.ts`, `candidates.ts`, `persist.ts`, `index.ts`
- Test: `tests/unit/discovery/candidates.test.ts`, `tests/integration/discovery/scan.test.ts`

**Interfaces:**
- Consumes: `RemoteExecutor`, `ExecContext`, parsers, `inferGitConfig`.
- Produces: `scanServer(ctx: ExecContext, options: {scanRoots: string[]; scanMaxDepth: number}): Promise<ScanResult>`.
- Produces: `persistScanResult(db, serverId, result, now): {created: number; updated: number; missing: number}`.
- Produces: `buildCandidates(input: {compose; containers; systemd; git}): ServiceCandidate[]` — чистая функция дедупликации.

- [ ] **Step 1: Написать падающие тесты дедупликации и частичного скана.**

```ts
const candidates = buildCandidates({ compose: [composeAt("/srv/app")], containers: [containerInCompose], systemd: [unitIn("/srv/app")], git: [repoAt("/srv/app")] });
expect(candidates).toHaveLength(1);
expect(candidates[0].type).toBe("compose");

const result = await scanServer(fakeCtx({ fail: [/docker compose ls/] }), { scanRoots: ["/srv"], scanMaxDepth: 4 });
expect(result.warnings.join(" ")).toMatch(/compose/i);
expect(result.candidates).toEqual([]);
expect(result.coverage.compose?.status).toBe("failed");
expect(persistScanResult(db, server.id, result, 3000).missing).toBe(0);
expect(getService(db, enabledCompose.id).state).toBe("enabled");
expect(buildCandidates({ compose: [composeAt("/srv/app")], containers: [], systemd: [], git: [repoAt("/srv")] })).toHaveLength(2);
expect(buildCandidates({ compose: [composeAt("/srv/app")], containers: [], systemd: [], git: [repoAt("/srv/app")] })).toHaveLength(1);
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/discovery/candidates.test.ts tests/integration/discovery/scan.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать scan.**

`scanServer` выполняет шаги spec 7.1 одной сессией, каждый шаг обёрнут в try/catch с warning и coverage; `LC_ALL=C`, таймауты, лимиты вывода. Compose: `docker compose ls --all --format json`; workdir = dirname первого config file; `config --format json`. SFTP/YAML fallback помечается partial при interpolation, `env_file`, `extends` или merge нескольких файлов и не возвращает ложный пустой набор. Systemd: list-units + show; фильтр `/usr`, `/lib`, `/etc`. Git: find по roots, `.git` file поддерживается; failed root → partial без mark-missing для этого root.

Dedup: compose владеет exact workdir; repo root равный workdir схлопывается; monorepo parent без точного совпадения остаётся git-candidate; несколько compose-проектов в repo сохраняются; systemd внутри git → restart-цель git без второго systemd apply; compose-label контейнеры пропускаются; пути нормализуются.

`persistScanResult` обновляет servers, делает upsert и передаёт в `markMissingServices` только coverage со status complete, преобразованное в seen identifiers. Partial/failed типы не обрабатываются. Результат scan job сохраняет coverage/warnings.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/discovery tests/integration/discovery`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/discovery src/lib/db/repositories/services.ts tests
git commit -m "feat: add server discovery, deduplication, and scan persistence"
```

---

## Task 10: Docker Helpers and Compose Check Strategy

**Files:**
- Create: `src/lib/updaters/types.ts`, `docker.ts`, `compose.ts`, `index.ts`
- Test: `tests/unit/updaters/docker.test.ts`, `compose.test.ts`, `tests/helpers/fake-executor.ts`, `fake-log.ts`
- Test fixtures: `tests/fixtures/docker/manifest-index.json`, `platform-manifest.json`, `repo-digests.json`

**Interfaces:**
- Produces: `ApplyResult = {success:boolean; errorCode?:ErrorCode; phase:"preflight"|"mutate"|"postcheck"|"complete"; remoteChange:"none"|"possible"|"confirmed"; recheck?:{attempted:boolean; errorCode?:ErrorCode}}`, `UpdateStrategy`:
  `type: ServiceType`; `check(ctx, service)`; `buildPlan(service): CommandPlan`; `preview(service)` делегирует `previewFromPlan`; `apply(ctx, service, log, plan)` исполняет переданный snapshot; использует `CheckResult` из Task 3 и CommandPlan из Task 1.
- Produces: `strategyFor(service: Service): UpdateStrategy`; для compose возвращает compose-стратегию.
- Produces: `inspectImages(ctx, images, arch?): Promise<ImageCheckResult>`; `getRemoteDigest(ctx, image, arch): Promise<{digest:string; kind:"index"|"platform"}|null>`, `getLocalDigests(ctx, image)`. Сравниваются только index digest с RepoDigests; `kind:"platform"` без реально полученного index digest → unknown. Index digest нельзя выводить из формы ответа: источник должен явно его возвращать.
- Produces: `checkCompose(ctx, service)`, `previewCompose(service)`.

- [ ] **Step 1: Написать падающий тест compose-check.**

```ts
const service = composeService({
  projectName: "demo", workdir: "/srv/a b", configFiles: ["/srv/a b/compose.yml"], buildServices: [],
});
const result = await strategyFor(service).check(fakeCtx({
  commands: [
    [/docker compose .* config --format json/, { stdout: JSON.stringify({ services: { web: { image: "nginx:1.25" } } }) }],
    [/docker info --format/, { stdout: "amd64\n" }],
    [/docker image inspect/, { stdout: JSON.stringify(["nginx@sha256:old"]) }],
    [/docker manifest inspect/, { stdout: fixtureMultiArch }],
  ],
}), service);
expect(result.status).toBe("update_available");
expect(result.details.images[0].remoteDigest).toBe("sha256:indexdigest");
const platformOnly = await inspectImages(fakeCtx({ manifestKind: "platform" }), ["nginx:1.25"], "amd64");
expect(platformOnly.images[0].status).toBe("unknown");
expect((await inspectImages(fakeCtx({ localDigest:"sha256:indexdigest", remoteDigest:"sha256:indexdigest" }), ["nginx:1.25"], "amd64")).images[0].status).toBe("ok");
for (const fixture of ["registry-error", "pinned-digest", "missing-local", "unknown-arch"]) {
  expect((await inspectImages(fakeCtx({ fixture }), ["nginx:1.25"], "amd64")).images[0].status).toBe("unknown");
}
expect(strategyFor(service).preview(service)).toEqual(previewFromPlan(strategyFor(service).buildPlan(service)));
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/updaters`  
Expected: FAIL.

- [ ] **Step 3: Реализовать Docker helpers и compose check.**

`FakeExecutor` реализует `RemoteExecutor`, матчит команды по regex/string и записывает их; `FakeLogSink` хранит записи.

`inspectImages`: архитектура через `docker info`; локальные RepoDigests; удалённый `docker manifest inspect --verbose`. Реальные fixtures должны различать manifest index и platform manifest. Индекс сравнивается с RepoDigests; platform-specific digest без индекса, неизвестная архитектура, отсутствующий local image, pinned digest и registry error → `unknown`. Разный сопоставимый digest → update_available; одинаковый → ok.

Compose images получать через `docker compose -p <project> -f ... --project-directory ... config --format json`; build-сервисы проверять git-behind. `buildPlan/previewCompose` возвращает один immutable plan с `-p`, `-f`, `--project-directory`; всё квотируется. apply до Task 14 — заглушка `APPLY_NOT_SUPPORTED`.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/updaters`  
Expected: PASS; registry error → `unknown`; multi-arch → правильный digest.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/updaters tests
git commit -m "feat: add Docker image checks and Compose update strategy"
```

---

## Task 11: Git, systemd and Standalone Container Strategies

**Files:**
- Create: `src/lib/updaters/git.ts`, `systemd.ts`, `container.ts`; Modify: `src/lib/updaters/index.ts`
- Test: `tests/unit/updaters/git.test.ts`, `systemd.test.ts`, `container.test.ts`

**Interfaces:**
- Produces: `checkGit(ctx, config)`, `checkSystemd(ctx, service)`, `checkContainer(ctx, service)`.
- Produces: `previewGit`, `previewSystemd`, `previewContainer`.
- Produces: `GitCheck` (`status`, `currentVersion`, `availableVersion`, `updateAvailable`, `ahead`, `behind`, `dirty`, `commits`, `errorCode?`).
- `strategyFor` теперь поддерживает все четыре типа; `container.apply` возвращает `APPLY_NOT_SUPPORTED`.

- [ ] **Step 1: Написать падающие тесты git/systemd/container.**

```ts
const git = gitService({ repoPath: "/srv/repo", restartCommand: "sudo -n systemctl restart api" });
const dirty = await strategyFor(git).check(fakeCtx({
  commands: [
    [/git -C .* fetch/, { code: 0 }],
    [/git -C .* status --porcelain/, { stdout: " M src/app.ts\n" }],
    [/git -C .* rev-list/, { stdout: "0\t2\n" }],
    [/git -C .* rev-parse --short HEAD/, { stdout: "abc123\n" }],
    [/git -C .* rev-parse --short @\{u\}/, { stdout: "def456\n" }],
  ],
}), git);
expect(dirty.details.dirty).toBe(true);
expect(dirty.updateAvailable).toBe(true);

const container = containerService({ containerName: "db", image: "postgres:16" });
await expect(strategyFor(container).apply(fakeCtx({}), container, new FakeLogSink()))
  .rejects.toMatchObject({ code: "APPLY_NOT_SUPPORTED" });
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/updaters/git.test.ts tests/unit/updaters/systemd.test.ts tests/unit/updaters/container.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать стратегии.**

Git check: fetch, status, rev-list, log (≤50), rev-parse; no upstream/detached → unknown. Все стратегии реализуют общий `buildPlan`; preview/apply equivalence закрепляется параметризованным тестом для compose/git/systemd.

Systemd без repo: updateCommand обязателен для apply, затем ровно один restart и `is-active/status -n 5`. Systemd, уже связанный с git, не имеет отдельного apply: git plan владеет единственным restartTarget. Container использует строгое Docker digest comparison и всегда запрещает apply.

Все имена путей/юнитов/веток — через `shellQuote`; `systemctl` restart для non-root — `sudo -n`.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/updaters`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/updaters tests
git commit -m "feat: add git, systemd, and container update checks"
```

---

## Task 12: Server CRUD API, Keys API and Server List/Add UI

**Files:**
- Modify: `src/lib/api/response.ts`
- Create: `src/lib/validation/server.ts`
- Create: `src/app/api/keys/route.ts`
- Create: `src/app/api/servers/route.ts`, `probe/route.ts`, `[id]/route.ts`, `[id]/probe/route.ts`, `[id]/confirm/route.ts`
- Create: `src/components/servers/ServerTable.tsx`, `ServerFormDialog.tsx`, `FingerprintDialog.tsx`
- Modify: `src/app/(dashboard)/servers/page.tsx`
- Test: `tests/unit/validation/server.test.ts`, `tests/unit/ssh/keys-api.test.ts`, `tests/integration/api/servers.test.ts`

**Interfaces:**
- Consumes: `connectServer`, `probeServer`, `listKeyFiles`, `resolveKeyPath`, server repository.
- Produces: `GET/POST /api/servers`, `GET/PATCH/DELETE /api/servers/[id]`, `POST /api/servers/probe`, `POST /api/servers/[id]/probe`, `POST /api/servers/[id]/confirm`, `GET /api/keys`.
- Produces: `serverInputSchema`, `serverPatchSchema`.

- [ ] **Step 1: Написать падающие тесты API-валидации и ключей.**

```ts
expect(serverInputSchema.safeParse({ name: "x", host: "bad host", port: 22, username: "root", keyFile: "k" }).success).toBe(false);
const keys = listKeyFiles(tmpKeys);
expect(keys.map((k) => k.name)).toEqual(["id_ed25519"]);
await expect(POST(createRequest("/api/servers", { ...valid, hostKeyFingerprint: undefined })))
  .resolves.toMatchObject({ status: 400 });
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/validation/server.test.ts tests/integration/api/servers.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать API и форму.**

`POST /api/servers` получает input + подтверждённый fingerprint, повторно вызывает `connectServer` с ожидаемым fingerprint и только после успешной publickey auth создаёт запись. Existing `confirm` делает то же перед `setServerFingerprint`. Смена ключа между probe и confirm → HOST_KEY_MISMATCH без сохранения. `PATCH` host/port сбрасывает fingerprint и требует новый probe/confirm; rotation не меняет старое значение до успешного confirm. `probe` не пишет БД/private key auth. DELETE каскадный. Все routes используют apiHandler; probe получает отдельный bucket 20 запросов/60 секунд на IP. Integration test меняет mock host key после probe, ожидает HOST_KEY_MISMATCH на confirm и проверяет неизменный старый fingerprint и нулевые remote commands при mismatch.

UI: таблица с client-side поиском/тегами для ~20 серверов. Диалог: поля → host-key-only probe → полный моноширинный SHA256 с копированием → обязательный checkbox о внешней сверке → confirm с повторным authenticated connect → сохранение. Mismatch получает отдельный blocking banner и rotation flow без bypass. Keyboard focus начинается на безопасном control, не проходит без checkbox и возвращается после закрытия; состояния loading/error/empty локализованы.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/validation tests/integration/api && npm run build`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/validation src/lib/api src/app/api/keys src/app/api/servers src/components/servers src/app/'(dashboard)'/servers tests
git commit -m "feat: add server CRUD, key listing, and TOFU confirmation UI"
```

---

## Task 13: Worker Runtime, Scan/Check Execution, Jobs API

**Files:**
- Create: `src/lib/jobs/log-writer.ts`, `bus.ts`, `worker.ts`, `execute.ts`
- Create: `src/lib/runtime.ts`, `src/instrumentation.ts`
- Create: `src/app/api/servers/[id]/scan/route.ts`, `[id]/check/route.ts`, `src/app/api/jobs/route.ts`, `[id]/route.ts`
- Modify: `src/lib/health.ts` / health route (runtime DB)
- Test: `tests/unit/jobs/log-writer.test.ts`, `tests/integration/jobs/worker.test.ts`, `tests/integration/jobs/execute.test.ts`

**Interfaces:**
- Consumes: `requireConfirmedFingerprint`/`assertServerConfirmed` из `src/lib/servers/api` перед любым connect к сохранённому серверу.
- Produces: `JobLogWriter` (`system`, `command`, `stdout`, `stderr`, `flush():Promise<void>`, `close():Promise<void>`; реализует LogSink), `JobLogBus` (`publish`, `subscribe(jobId,listener,{maxBuffered:1000})`, `publishEnd`), `JobLogEntry`. Bus queue ограничена и overflow возвращает subscriber error/close для reconnect из SQLite.
- Produces: `JobWorker` (`start`, `stop`, `cancel(jobId)`), `startRuntime(): Promise<AppRuntime>`, `getRuntime()`. Active AbortController завершается при cancelRequestedAt; running apply не имеет cancellation path.
- Produces: `executeJob(deps: JobDeps, job, log): Promise<void>`; `JobDeps` injects `db`, `connect`, `scanServer`, `strategyFor`.
- Produces: `POST /api/servers/[id]/scan`, `POST /api/servers/[id]/check`, `GET /api/jobs`, `GET /api/jobs/[id]`.

- [ ] **Step 1: Написать падающие тесты worker и усечения лога.**

```ts
const log = new JobLogWriter(db, job.id, bus, 20, () => 1);
log.stdout("1234567890");
log.stdout("abcdefghij");
log.stdout("after-limit");
log.stdout("🙂");
await log.close();
expect(getJobLogText(db, job.id)).toContain("[log truncated]");
expect(Buffer.byteLength(getJobLogText(db, job.id), "utf8")).toBeLessThanOrEqual(20 + Buffer.byteLength("[log truncated]"));
expect(getMaxLogSeq(db, job.id)).toBe(4);

const worker = new JobWorker({ db, deps: fakeDeps, settings: { globalConcurrency: 1 }, run: (job) => fakeRun(job) });
await worker.tick();
expect(fakeRun.runningJobs()).toHaveLength(1);
await fakeRun.finishFirst();
await worker.tick();
expect(fakeRun.startedJobIds()).toHaveLength(2);
expect(fakeRun.runningJobs()).toHaveLength(1);
// Два queued job одного сервера дополнительно проверяют DB per-server serialization при globalConcurrency=3.
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/jobs/log-writer.test.ts tests/integration/jobs/worker.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать runtime/worker.**

`startRuntime`: `loadEnv` → `getDb` → `migrateDatabase` → `recoverRunningJobs` → `startWorker` → `startScheduler` (позже) → `startRetention` (позже). `instrumentation.ts` вызывает только для `NEXT_RUNTIME === "nodejs"` и не в `phase-production-build`; singleton в `globalThis`.

Worker: цикл 1 с; глобальный лимит и DB per-server guard; claimNextJob с activeServers; AbortController и timeout по kind. LogWriter буферизует до 50 entries или 100 ms, считает Buffer.byteLength UTF-8, ограничивает 10 МБ с одним truncation marker, пишет seq/logBytes короткими транзакциями; terminal close/flush ровно один раз, затем publishEnd. Abort может потерять только последний небольшой буфер.

Queued cancel обрабатывается репозиторием для любого kind. Running scan/check/apt_check получает cancelRequestedAt + AbortSignal; apply/apt_apply → JOB_NOT_CANCELLABLE. Если cancelRequestedAt установлен, worker завершает cancelled; late success не перезаписывает terminal. Retry apply не создаётся worker/API.

`executeJob`:
- Перед любым connect к сохранённому серверу вызывать `requireConfirmedFingerprint(server)`; `null`/пустой fingerprint → `HOST_KEY_UNCONFIRMED` до SSH authentication и любых команд.
- `scan`: `requireConfirmedFingerprint` → connect → `scanServer` → `persistScanResult`.
- `check` (serviceId null): `requireConfirmedFingerprint` → connect → все enabled сервисы → check/update; ошибки элементов сохраняются в `jobs.result.items` с `{serviceId,status,errorCode?}` и counts. Job может остаться succeeded только с structured partial summary; UI обязан показать частичный результат. `lastCheckAt` обновляется в finally; `lastSuccessfulCheckAt` только при успешной полной проверке.
- `check` (serviceId): `requireConfirmedFingerprint` → один сервис; successful single check не устанавливает server-wide lastSuccessfulCheckAt.
- `apply`/`apt_*`: заглушки `NOT_IMPLEMENTED` до Task 14/16.
- При подключении обновлять `servers.status`/`lastSeenAt`/`lastError`.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/jobs tests/integration/jobs`  
Expected: PASS; recovery, лимит, сериализация, truncation. Добавить regression-тест: `scan`/`check` на сервере без подтверждённого fingerprint завершаются `HOST_KEY_UNCONFIRMED`, а mock SSH получает ноль authentication attempts и ноль exec-команд.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/jobs src/lib/runtime.ts src/instrumentation.ts src/lib/health.ts src/app/api/servers src/app/api/jobs tests
git commit -m "feat: add in-process worker, scan/check execution, and jobs API"
```

---

## Task 14: Apply for Compose, Git and systemd, Preview API

**Files:**
- Modify: `src/lib/updaters/compose.ts`, `git.ts`, `systemd.ts`
- Create: `src/app/api/services/[id]/apply/route.ts`, `preview/route.ts`, `src/app/api/services/preview/route.ts`
- Modify: `src/lib/jobs/execute.ts`
- Test: `tests/unit/updaters/apply.test.ts`, `tests/integration/jobs/apply.test.ts`, `tests/integration/api/preview.test.ts`

**Interfaces:**
- Consumes: `requireConfirmedFingerprint`/`assertServerConfirmed` из `src/lib/servers/api` перед любым connect к сохранённому серверу.
- Produces: `applyCompose(ctx, service, log, plan): Promise<ApplyResult>`, `applyGit`, `applySystemd`; plan обязательно совпадает с preview snapshot.
- Produces: `GET /api/services/[id]/preview` → `{preview, commandPlan, commandPlanHash, serviceUpdatedAt, warnings}`; `POST /api/services/preview` — тот же payload для unsaved config editor; `POST /api/services/[id]/apply` принимает `{serviceUpdatedAt:number; commandPlanHash:string}`.
- Produces: `executeApply(deps, job, log)`; читает immutable job.payload, повторно сверяет service.updatedAt/config перед connect/exec; после возможного изменения — best-effort read-only recheck, который не заменяет основной ApplyResult.

- [ ] **Step 1: Написать падающий тест порядка команд apply.**

```ts
const result = await strategyFor(composeService).apply(fakeCtx({
  commands: [
    [/git -C .* status --porcelain/, { stdout: "" }],
    [/git -C .* pull --ff-only/, { code: 0 }],
    [/docker compose .* pull/, { code: 0 }],
    [/docker compose .* build/, { code: 0 }],
    [/docker compose .* up -d/, { code: 0 }],
  ],
}), composeService, new FakeLogSink(), composePlan);
expect(result.success).toBe(true);
expect(fakeCtx.commands.map(String).join("\n")).toMatch(/pull[\s\S]*build[\s\S]*up -d/);

const bad = await strategyFor(gitService).apply(fakeCtx({ status: " M file" }), gitService, new FakeLogSink(), gitPlan);
expect(bad).toMatchObject({ success: false, errorCode: "GIT_DIRTY", remoteChange: "none" });
const partial = await applyGit(fakeCtx({ pull: {code:0}, build: {code:1} }), gitService, new FakeLogSink(), gitPlan);
expect(partial).toMatchObject({ success:false, errorCode:"BUILD_FAILED", phase:"mutate", remoteChange:"confirmed" });
const disconnected = await applyGit(fakeCtx({ pull: new SshDisconnectAfterSend() }), gitService, new FakeLogSink(), gitPlan);
expect(disconnected.remoteChange).toBe("possible");
expect(fakeCtx.commands.filter(isMutating)).toHaveLength(1);
for (const phase of ["preflight", "pull", "build", "restart"] as const) {
  const ctx = fakeCtx({ disconnectAt: phase });
  const outcome = await applyGit(ctx, gitService, new FakeLogSink(), gitPlan);
  expect(outcome.remoteChange).toBe(phase === "preflight" ? "none" : "possible");
  expect(ctx.reexecCount).toBe(0);
}
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/updaters/apply.test.ts tests/integration/jobs/apply.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать apply.**

Compose: git dirty → GIT_DIRTY; pull fail → GIT_DIVERGED/GIT_PULL_FAILED; pull/build fail → не делать up; up fail → COMPOSE_UP_FAILED; ps best-effort. Git: валидировать restartCommand до изменений; dirty; pull; build; restart; status. Systemd: repoPath → git plan, иначе updateCommand; пусто → CONFIG_INVALID; ровно один restart и postcheck. Все выполняют только steps переданного plan, отслеживают phase и remoteChange; disconnect после send = possible, auto re-exec запрещён.

Preview строит plan из текущего validated config и SHA-256 canonical JSON. Apply route повторно строит plan, сравнивает hash + serviceUpdatedAt, затем enqueue сохраняет `{serviceUpdatedAt,configSnapshot,commandPlan,commandPlanHash}`. Worker перед connect вызывает `requireConfirmedFingerprint(server)`; `null`/пустой fingerprint → `HOST_KEY_UNCONFIRMED` до SSH authentication и команд. Перед первой remote командой worker повторно проверяет enabled, updatedAt/config и conflicts. Любое расхождение preview → PREVIEW_STALE, executor не вызывается. Тесты: config changed между preview/enqueue и между enqueue/worker; оба не имеют SSH exec. Отдельный regression-тест: apply на сервере без подтверждённого fingerprint завершается `HOST_KEY_UNCONFIRMED` и выполняет ноль SSH auth/commands. lastAppliedAt ставится только успешному apply. Best-effort recheck failure сохраняется отдельно и не превращает failed build в success.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/updaters tests/integration/jobs/apply.test.ts tests/integration/api/preview.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/updaters src/lib/jobs/execute.ts src/app/api/services tests
git commit -m "feat: add compose, git, and systemd apply with previews"
```

---

## Task 15: SSE Logs, Job Pages, Cancel and Retry

**Files:**
- Create: `src/lib/views/jobs.ts`
- Create: `src/app/api/jobs/[id]/logs/route.ts`, `logs/download/route.ts`, `cancel/route.ts`, `retry/route.ts`
- Create: `src/components/jobs/JobLogViewer.tsx`, `JobStatusBadge.tsx`, `JobTable.tsx`
- Create: `src/app/(dashboard)/jobs/page.tsx`, `jobs/[id]/page.tsx`
- Test: `tests/integration/api/sse.test.ts`, `tests/unit/jobs/ansi.test.ts`

**Interfaces:**
- Produces: `getJobsPageData(db, filter, page): Promise<{rows; total}>`.
- Produces: `GET /api/jobs/[id]/logs` (SSE, `Last-Event-ID`), `GET /api/jobs/[id]/logs/download`, `POST /api/jobs/[id]/cancel`, `POST /api/jobs/[id]/retry`.
- Produces: `JobLogViewer` (EventSource states live/reconnecting/finished/offline, pause-aware autoscroll, search, stream filter, tail/bounded rendering, ANSI escaped HTML и plain-text copy), `JobTable`, `JobStatusBadge`.

- [ ] **Step 1: Написать падающий SSE-тест.**

```ts
await appendJobLog(db, job.id, { stream: "stdout", chunk: "one\n", createdAt: 1 });
await appendJobLog(db, job.id, { stream: "stderr", chunk: "two\n", createdAt: 2 });
const response = await GET(new Request(`http://local/api/jobs/${job.id}/logs`, { headers: { "Last-Event-ID": "1" } }), { params: Promise.resolve({ id: job.id }) });
const reader = response.body!.getReader();
const text = new TextDecoder().decode((await reader.read()).value);
expect(text).toContain("two");
expect(text).not.toContain("one");
const raced = await collectSse({ job, after: 0, backlogSeq: [1, 2], liveDuringBacklogSeq: [2] });
expect(raced.filter((event) => event.id === "2")).toHaveLength(1);
expect((await GET(requestWithLastEventId(job.id, "not-a-number"), jobParams(job.id))).status).toBe(400);
const ended = await collectSse({ job, after: 0, finishBetweenBacklogAndLive: true });
expect(ended.at(-1)?.event).toBe("end");
const overflow = await collectSse({ job, maxBuffered: 1, liveDuringBacklogSeq: [2, 3] });
expect(overflow.closed).toBe(true);
expect((await collectSse({ job, after: 1 })).map((event) => event.id)).toContain("3");
```

Тестовый `collectSse` управляет deferred backlog/live hooks и парсит events; `requestWithLastEventId` формирует Request. Отдельные assertions: heartbeat не имеет `id`, `AbortController.abort()` оставляет 0 subscribers и останавливает heartbeat по fake timers.

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/integration/api/sse.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать SSE и страницы.**

SSE: runtime=nodejs; сначала subscribe+buffer live, затем backlog по validated Last-Event-ID/after, затем sorted/dedup live seq>backlog; повторная terminal-проверка закрывает end-race. event id=job_logs.seq; heartbeat `: ping\n\n` без id; X-Accel-Buffering:no. Subscriber buffer ≤1000; overflow закрывает поток, клиент reconnect с последним ID. request.signal очищает subscription/heartbeat. Download text/plain, только admin через apiHandler.

Cancel: queued любого kind → cancelled атомарно; running scan/check/apt_check → cancellation requested; running apply/apt_apply → 409. Retry read-only создаёт новый job без изменения старого. Retry apply/apt_apply → 409 APPLY_RETRY_REQUIRES_PREVIEW и ссылку/подсказку на новый check/preview.

UI: filters/batchId/page в URL, server-side pagination 50/100 со stable tie-breaker. Batch показывает counts и per-item states. Server-wide check с частными ошибками показывает warning summary и per-item errors, а не безусловный зелёный успех. Job page различает queued/running/finished, elapsed и фактическую phase без выдуманного процента; queued apply cancellable, running apply нет. Autoscroll останавливается при scroll up, показывает новые строки и возврат к tail; большой лог открывается с tail, rendering ограничен, download полный. ANSI HTML экранируется; copy/download plain text; reconnect не очищает лог. Лог не использует навязчивый aria-live, connection status объявляется отдельно.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/integration/api/sse.test.ts tests/unit/jobs/ansi.test.ts && npm run build`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/app/api/jobs src/components/jobs src/app/'(dashboard)'/jobs tests
git commit -m "feat: add SSE job logs, download, cancel, retry, and job pages"
```

---

## Task 16: APT Check/Apply and Package APIs

**Files:**
- Create: `src/lib/apt/types.ts`, `parsers.ts`, `check.ts`, `apply.ts`
- Create: `src/app/api/servers/[id]/apt/check/route.ts`, `apt/apply/route.ts`, `apt/preview/route.ts`, `packages/route.ts`
- Modify: `src/lib/jobs/execute.ts` (`apt_check`, `apt_apply`)
- Test: `tests/unit/apt/parsers.test.ts`, `tests/unit/apt/check.test.ts`, `tests/integration/jobs/apt.test.ts`

**Interfaces:**
- Produces: `AptCheckResult` (`packages`, `rebootRequired`, `errorCode?`, `errorMessage?`), `checkApt(ctx): Promise<AptCheckResult>`, `buildAptPlan(input:{isRoot:boolean}): CommandPlan`, `previewApt(input:{isRoot:boolean})` через previewFromPlan, `applyApt(ctx, plan): Promise<ApplyResult>`. apt_apply payload хранит plan/hash; disconnect → possible, auto re-exec запрещён.
- Produces: `POST /api/servers/[id]/apt/check`, `POST /api/servers/[id]/apt/apply` с body `{commandPlanHash:string}`, `GET /api/servers/[id]/apt/preview` → `{preview,commandPlan,commandPlanHash}`, `GET /api/servers/[id]/packages`.

- [ ] **Step 1: Написать падающие тесты apt.**

```ts
expect(parseAptSimulation("Inst curl [8.5.0] (8.6.0 Debian:12.5/stable-security [amd64])"))
  .toEqual([{ package: "curl", currentVersion: "8.5.0", newVersion: "8.6.0", isSecurity: true }]);
const locked = await checkApt(fakeCtx({ commands: [[/apt-get update/, { stderr: "Could not get lock /var/lib/dpkg/lock-frontend", code: 100 }]] }));
expect(locked.errorCode).toBe("APT_LOCKED");
const command = previewApt({ isRoot: false }).map((item) => item.command).join(" ");
expect(command).toContain("--force-confdef");
expect(command).toContain("--force-confold");
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/apt tests/integration/jobs/apt.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать apt.**

`sudo -n true` (или без sudo при `isRoot`), `apt-get update`, `apt-get -s upgrade`, парсинг `Inst`, security по `-security`, reboot-файл. Apply — точная команда из spec с `DEBIAN_FRONTEND=noninteractive`, `--force-confdef`, `--force-confold`, без `dist-upgrade`/`autoremove`/reboot. Lock → `APT_LOCKED`.

`apt_check`: packagesCheckedAt/rebootRequired обновляются только после успешного полного снимка; lastAptCheckAt — в finally после любой попытки. Ошибка check → failed и не очищает предыдущие package_updates как «нет обновлений». `apt_apply`: immutable preview plan → apply → best-effort recheck; recheck не маскирует failed/disconnected apply. Running apt_apply не отменяется, queued можно, retry требует нового preview.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/apt tests/integration/jobs/apt.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/apt src/app/api/servers src/lib/jobs/execute.ts tests
git commit -m "feat: add APT update checks, apply, and package APIs"
```

---

## Task 17: Scheduler, Retention and Bootstrap Hooks

**Files:**
- Create: `src/lib/jobs/scheduler.ts`, `retention.ts`
- Modify: `src/lib/runtime.ts`, `src/lib/db/repositories/servers.ts`
- Test: `tests/unit/jobs/scheduler.test.ts`, `retention.test.ts`, `tests/integration/runtime.test.ts`

**Interfaces:**
- Produces: `computeDueServers(db, now, settings): Array<{serverId; kind:"check"|"apt_check"}>`, `startScheduler(deps): () => void`, `runRetention(db, now, settings): {logs:number; jobs:number; checks:number}`.
- Produces: `startRetention(deps): () => void`.

- [ ] **Step 1: Написать падающие тесты due/jitter/retention.**

```ts
const settings = { ...DEFAULT_SETTINGS, checkIntervalHours: 6 };
// сервер создан через updateServerDiscovery с aptAvailable=false
const due = computeDueServers(db, now, settings);
expect(due).toEqual([{ serverId: server.id, kind: "check" }]);
// повторный вызов сразу — пусто; после +6h+jitter — снова check.
// failed lastCheckAt без соответствующего lastSuccessfulCheckAt → due через 15 минут, не через 60 секунд/6 часов.
// manual attempt также обновляет timestamp и отодвигает scheduler.
const retention = runRetention(db, now + 100 * DAY, settings);
expect(retention).toEqual({ logs: 1, jobs: 1, checks: 1 });
// 1201 expired rows: не более 500 rows на DELETE и не более 10 batches за run; активный job/log не удаляется.
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/jobs/scheduler.test.ts tests/unit/jobs/retention.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать планировщик и retention.**

Scheduler tick 60 с; due по timestamps попыток + interval + deterministic jitter. Для check успех определяется соответствующим lastSuccessfulCheckAt, для apt — packagesCheckedAt. Если последняя попытка неуспешна, due = attempt + 15 минут; после успеха = success + 6 часов + jitter. Manual attempt учитывается одинаково. Equivalent active jobs пропускаются через центральный enqueue; только createdBy=scheduler; auto apply запрещён.

Retention запускается при старте и раз в 24 ч; DELETE выполняется короткими транзакциями до 500 rows и до 10 batches/run; активные jobs и их logs исключаются. Отдельно удаляются logs/jobs/checks по настройкам. Fake timers проверяют 15 минут, 6 часов, jitter и отсутствие повторного tick-spam.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/jobs tests/integration/runtime.test.ts`  
Expected: PASS; bootstrap стартует и останавливается без утечек.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/jobs src/lib/runtime.ts src/lib/db/repositories/servers.ts tests
git commit -m "feat: add scheduler with jitter and data retention"
```

---

## Task 18: Server Detail UI — Services, Found, Packages, History, Settings

**Files:**
- Create: `src/lib/views/server-detail.ts`, `src/lib/format.ts`
- Create: `src/components/servers/ServerHeader.tsx`, `src/components/services/ServiceTable.tsx`, `src/components/packages/PackageTable.tsx`
- Create: `src/app/(dashboard)/servers/[id]/page.tsx`
- Create: `src/app/api/servers/[id]/services/route.ts`
- Modify: `src/app/(dashboard)/servers/page.tsx` (actions)
- Test: `tests/unit/views/server-detail.test.ts`, `tests/unit/format.test.ts`

**Interfaces:**
- Produces: `getServerDetail(db, serverId, query): Promise<ServerDetail>` (`server`, paginated `services`, `packages`, `found`, `jobs`, `fingerprint`, `activeJobs`); query содержит tab/filter/sort/page/pageSize.
- Produces: `GET /api/servers/[id]/services?state=...` (список сервисов сервера).
- Produces: `formatDateTime`, `formatDuration`, `formatBytes`, `shortDigest`.
- Produces UI tabs: «Сервисы», «Пакеты», «Найдено», «История», «Настройки».

- [ ] **Step 1: Написать падающий тест view-данных.**

```ts
const detail = await getServerDetail(db, server.id);
expect(detail.services.map((s) => s.state)).toContain("enabled");
expect(detail.found.every((s) => s.state === "discovered")).toBe(true);
expect(detail.packages[0].package).toBe("curl");
expect(formatDuration(65_000)).toBe("1м 5с");
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/views tests/unit/format.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать страницу.**

Breadcrumbs `Серверы → {server}`; шапка: статус, ОС, Docker/Compose, последняя попытка и последняя успешная проверка, active job link, действия. Вкладки/filter/sort/page через searchParams и Back/Forward. Services/jobs — server-side pagination 50/100 и stable tie-breaker; Services использует reusable ServiceTable из Task 20 без нового обязательного client API.

Каждая таблица различает initial loading, background refresh со старыми данными, пустой реестр, пустой filter result, ok/no updates, unknown/stale и error+retry. Disabled action содержит причину. Long operation показывает queued/running/elapsed/phase и не создаёт duplicate при повторном клике. «Найдено» — discovered плюс сохранённые scan coverage/warnings; partial coverage получает warning и не выглядит полным пустым реестром; «Пакеты» — stale/unknown + reboot; «История» — jobs; «Настройки» — form/fingerprint rotation/delete. Все controls keyboard accessible, status не только цветом, RU/EN и light/dark.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/views tests/unit/format.test.ts && npm run build`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/views src/lib/format.ts src/components/servers src/components/services src/components/packages src/app/'(dashboard)'/servers tests
git commit -m "feat: add server detail tabs for services, packages, found, and history"
```

---

## Task 19: Service Detail, Config Editor, Preview/Confirm and Bulk Actions

**Files:**
- Create: `src/lib/views/service-detail.ts`
- Create: `src/components/services/ServiceConfigEditor.tsx`, `ServiceActions.tsx`, `ApplyConfirmDialog.tsx`
- Create: `src/app/(dashboard)/services/[id]/page.tsx`
- Create: `src/app/api/services/[id]/route.ts` (GET/PATCH/DELETE), `state/route.ts`, `check/route.ts`, `src/app/api/services/bulk/route.ts`
- Test: `tests/unit/views/service-detail.test.ts`, `tests/integration/api/bulk.test.ts`, `tests/unit/validation/service.test.ts`

**Interfaces:**
- Produces: `getServiceDetail(db, id): Promise<ServiceDetail>` (`service`, `checks`, `jobs`).
- Produces: `GET/PATCH/DELETE /api/services/[id]` (PATCH — имя и config; DELETE — только не-enabled), `POST /api/services/[id]/state` (`{state}`), `POST /api/services/[id]/check`, `POST /api/services/bulk` (`{action:"check"|"apply"; ids}`).
- Produces: `ApplyConfirmDialog` — сервер/сервис/тип, last successful check, preflight и mutating groups, dirty/diverged/no-rollback risks, eligible/ineligible items, safe initial focus; toast только «queued» + ссылка на job/batch.
- Produces bulk request `{action:"check"|"apply"; ids:string[]; confirmations?:Array<{id;serviceUpdatedAt;commandPlanHash}>}` и response `{batchId:string|null; items:Array<{id;outcome:"created"|"skipped"|"unsupported"|"failed"; jobId?; code?}>}`. Сумма items=ids.length; лимит 100.

- [ ] **Step 1: Написать падающий тест bulk и валидации конфига.**

```ts
const mixed = await POSTBulk({ action: "apply", ids: [containerService.id, gitService.id, activeService.id], confirmations: validConfirmations });
expect(mixed.body.items).toEqual(expect.arrayContaining([
  expect.objectContaining({ id: containerService.id, outcome: "unsupported", code: "APPLY_NOT_SUPPORTED" }),
  expect.objectContaining({ id: gitService.id, outcome: "created" }),
  expect.objectContaining({ id: activeService.id, outcome: "skipped" }),
]));
expect(mixed.body.items).toHaveLength(3);
const ok = await POSTBulk({ action: "check", ids: [gitService.id, composeService.id] });
expect(ok.body.batchId).toBeTruthy();
expect(ok.body.items.filter((i) => i.outcome === "created")).toHaveLength(2);
expect((await POSTBulk({ action:"check", ids: Array.from({length:101}, () => "id") })).status).toBe(400);
expect(serviceConfigSchema("git").safeParse({ repoPath: "relative" }).success).toBe(false);
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/integration/api/bulk.test.ts tests/unit/validation/service.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать страницу и bulk.**

Breadcrumbs `Серверы → {server} → {service}`. Редактор по типу; structured changes заново строят restart command и явно показывают diff. Container read-only; apply заблокирован для container/missing с причиной. PATCH updatedAt меняет snapshot version.

Перед single/bulk apply UI получает preview/hash для каждого eligible id. Dialog разделяет preflight/mutating, показывает риски и ineligible. Apply API создаёт snapshot jobs через общий enqueue. Apply/bulk mutations используют apiHandler; bulk имеет отдельный bucket 20 запросов/60 секунд на IP. Bulk не отклоняет весь список из-за одного container: created/skipped/unsupported/failed возвращаются per item, batchId объединяет только созданные jobs. Progress на `/jobs?batchId=...` содержит counts/per-item, poll с cleanup.

Dialog закрывается после enqueue, фокус возвращается; сообщение означает только queued и ссылается на batch/job. Повторный клик disabled. Selection до 100 ID явно указывает, входят ли другие страницы. Keyboard-only, RU/EN, light/dark и 200% zoom входят в component/E2E checks.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/views tests/unit/validation tests/integration/api/bulk.test.ts && npm run build`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/views src/lib/validation src/components/services src/app/'(dashboard)'/services src/app/api/services tests
git commit -m "feat: add service detail, config editor, preview, and bulk actions"
```

---

## Task 20: Global Services, Overview, Settings and Check-All

**Files:**
- Create: `src/lib/views/overview.ts`, `src/lib/views/services.ts`
- Create: `src/app/(dashboard)/services/page.tsx`
- Create: `src/components/dashboard/StatsCards.tsx`, `RecentJobs.tsx`
- Create: `src/components/settings/SettingsForm.tsx`
- Modify: `src/app/(dashboard)/page.tsx`, `settings/page.tsx`
- Create: `src/app/api/servers/check-all/route.ts`, `src/app/api/settings/route.ts`
- Test: `tests/unit/views/overview.test.ts`, `tests/unit/views/services.test.ts`, `tests/unit/validation/settings.test.ts`, `tests/integration/api/check-all.test.ts`

**Interfaces:**
- Produces: `getOverviewData(db, now): Promise<OverviewData>` (counts, servers, recentJobs, lastCheck).
- Produces: `getServicesPageData(db, query): Promise<{rows; total}>` с server-side filter по serverId/tag/type/state/updateStatus/search, stable sort и pageSize 50/100; `/services` server-rendered и переиспользует ServiceTable, отдельный client API не добавляется.
- Produces: `GET/PATCH /api/settings`, `POST /api/servers/check-all`.
- Produces: `settingsFormSchema`.

- [ ] **Step 1: Написать падающие тесты.**

```ts
const overview = await getOverviewData(db, 1000);
expect(overview.servers).toHaveLength(2);
expect(overview.updates).toBe(1);
expect(settingsFormSchema.safeParse({ ...DEFAULT_SETTINGS, globalConcurrency: 0 }).success).toBe(false);
const res = await POSTCheckAll();
expect(res.body.jobs.length).toBeGreaterThanOrEqual(2);
const page = await getServicesPageData(db, { updateStatus:"update_available", sort:"server", page:1, pageSize:50 });
expect(page.rows.every((row) => row.check.status === "update_available")).toBe(true);
expect((await getServicesPageData(db, { updateStatus:"update_available", sort:"server", page:1, pageSize:50 })).rows).toEqual(page.rows);
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/views/overview.test.ts tests/unit/validation/settings.test.ts tests/integration/api/check-all.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать обзор и настройки.**

`/services`: глобальный ответ «что можно обновить», columns server/service/type/update/status/last successful check/actions. Filters/sort/page в URL, Back/Forward восстанавливают состояние; empty registry и empty filter различаются. Breadcrumbs ведут назад к server/service/job. Pagination 50/100 без преждевременной virtualization.

Обзор: online/offline, updates (unknown отдельно, не «no updates»), active jobs, last successful check, быстрые actions и лента. Check-all использует центральный enqueue/dedup, возвращает per-server created/skipped и имеет отдельный bucket 20 запросов/60 секунд на IP. Settings: interval/concurrency/roots/depth/retention/log max/locale/timezone, zod validation; настройки видны без рестарта (кроме TZ).

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/views tests/unit/validation tests/integration/api/check-all.test.ts && npm run build`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/views src/components/dashboard src/components/settings src/app/'(dashboard)' src/app/api/servers/check-all src/app/api/settings tests
git commit -m "feat: add overview dashboard, settings, and check-all"
```

---

## Task 21: Docker, CI, E2E and Documentation

**Files:**
- Create: `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `README.md`, `.github/workflows/ci.yml`
- Create: `playwright.config.ts`, `tests/e2e/global-setup.ts`, `tests/e2e/mock-ssh.ts`, `tests/e2e/auth.spec.ts`, `tests/e2e/server.spec.ts`, `tests/e2e/updates.spec.ts`, `tests/e2e/jobs.spec.ts`, `tests/e2e/services.spec.ts`, `tests/e2e/accessibility.spec.ts`, `tests/e2e/i18n.spec.ts`
- Create: `scripts/test-backup-restore.ts`, `docs/runbooks/backup-restore.md`
- Modify: `.env.example`, `package.json`
- Test: E2E suite; Docker build; full verification.

**Interfaces:**
- Consumes: всё приложение и `GET /api/health`.
- Produces: запуск `docker compose up -d --build`; Caddy-пример; инструкции по ключам/бэкапу; CI.

- [ ] **Step 1: Написать падающий E2E login-тест.**

```ts
test("wrong password is rejected and correct login opens dashboard", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Пароль").fill("wrong");
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByText("Неверный пароль")).toBeVisible();
  await page.getByLabel("Пароль").fill(process.env.E2E_ADMIN_PASSWORD!);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page).toHaveURL("/");
});
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx playwright test tests/e2e/auth.spec.ts`  
Expected: FAIL — Playwright config/mock server отсутствуют.

- [ ] **Step 3: Реализовать Docker, E2E-инфраструктуру и CI.**

Dockerfile: multi-stage `node:22-bookworm-slim`, build deps для `better-sqlite3`, `npm ci`, `npm run build`, standalone runtime, `drizzle/` копируется, `ENV MIGRATIONS_DIR=/app/drizzle`, non-root user (uid 1001), `data`/`keys` volumes, `EXPOSE 3000`, `CMD ["node","server.js"]`. Compose — из spec; `COOKIE_SECURE` и `BIND_ADDR` из env; healthcheck через `node -e fetch`.

E2E: mock SSH на ssh2.Server, отдельная временная SQLite, KEYS_DIR 0600, COOKIE_SECURE=false. Обязательные сценарии: login/rate limit; host-key-only probe → confirm → scan → enable; check → preview → apply → live log → reconnect; successful pull+failed build warning; bulk created/skipped/unsupported/failed; queued apply cancel; host key mismatch/rotation; `/services` URL filters/back; keyboard-only dialogs/tables; RU/EN, light/dark, 1280×720, 768×1024, 200% zoom. Horizontal scroll допустим только внутри table; цель цветового контраста WCAG AA.

README/runbook: env/secrets/TRUST_PROXY, permissions, Compose/Caddy, отсутствие auto-rollback. Backup через SQLite `.backup`, восстановление на остановленном app, согласованная обработка `-wal/-shm`, migrations и healthcheck. `scripts/test-backup-restore.ts` создаёт временную file DB с данными, выполняет better-sqlite3 `backup()`, restore в новый путь, `PRAGMA integrity_check` и чтение rows; npm script `test:backup-restore` запускается в CI.

CI: Node 22, `npm ci`, `format:check`, `lint`, `typecheck`, `test`, `test:backup-restore`, `build`, `docker build`; отдельный job E2E с Chromium.

- [ ] **Step 4: Проверить полный сценарий.**

Run:
```bash
npm run format:check
npm run typecheck
npm run lint
npm test
npm run build
docker build -t updater:test .
npx playwright test
npm run test:backup-restore
```
Expected: всё зелёное; healthcheck контейнера проходит; E2E-сценарии проходят.

- [ ] **Step 5: Commit.**

```bash
git add Dockerfile docker-compose.yml .dockerignore README.md docs/runbooks/backup-restore.md scripts/test-backup-restore.ts .github playwright.config.ts tests/e2e .env.example package.json package-lock.json
git commit -m "chore: add Docker deployment, CI, and end-to-end tests"
```

---

## Acceptance Checklist

- [ ] 20 серверов добавляются, сканируются, кандидаты включаются и настраиваются.
- [ ] Compose/git/apt/standalone-контейнеры корректно показывают обновления; registry error → `unknown`.
- [ ] Выборочное и массовое применение работает; SSE-логи живые; история сохраняется.
- [ ] SSH-ключи не в БД; вход обязателен; fingerprint подтверждается; несовпадение блокирует подключение.
- [ ] `running` после рестарта → `interrupted`, без автоповтора.
- [ ] RU/EN полностью доступны; ключи словарей совпадают.
- [ ] `docker compose up -d --build` и healthcheck проходят на `192.168.1.110`.
- [ ] `typecheck`, lint, unit/integration/E2E зелёные; Docker-образ собирается.
- [ ] Нет автоматического применения/отката; standalone-контейнеры только мониторинг.
- [ ] Partial discovery не создаёт missing; восстановленный enabled-сервис остаётся enabled; stale preview не выполняет SSH mutations.
- [ ] Queued apply отменяется, running apply нет; failed pull/build и SSH disconnect имеют корректные remoteChange/phase без auto-retry.
- [ ] Race-тесты не допускают двух running на сервер или перезаписи terminal; SSE backlog/live без потерь/дубликатов и с bounded buffers.
- [ ] Первичный probe не выполняет publickey auth; host key mismatch/rotation не имеют bypass.
- [ ] Глобальный `/services`, per-item bulk, URL filters, state matrix, keyboard/RU/EN/light-dark/responsive сценарии проходят.
- [ ] Backup restore drill и `integrity_check` проходят.
