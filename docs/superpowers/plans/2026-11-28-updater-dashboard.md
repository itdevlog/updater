# Updater Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Собрать self-hosted веб-дашборд, который находит сервисы на ~20 Debian/Ubuntu-серверах по SSH, проверяет доступные обновления и применяет выбранные обновления вручную с живыми логами и историей.

**Architecture:** Один процесс Next.js 16 (App Router) с встроенным воркером. SQLite хранит реестр, очередь задач, историю и настройки; `ssh2` выполняет команды; discovery/updater-модули изолируют типы сервисов; SSE отдаёт логи. Приложение всегда работает в одном экземпляре.

**Tech Stack:** Node.js 22, TypeScript strict, Next.js 16.4.6, React 19.3.1, Tailwind CSS 4.3.5, shadcn/ui, Drizzle ORM 0.45.4, better-sqlite3 13.2.0, ssh2 1.17.0, jose 6.2.18, zod 4.6.7, pino 10.4.0, nanoid 6.0.2, yaml 2.9.1, Vitest 5.1.2, Playwright 1.65.1.

**Spec:** `docs/superpowers/specs/2026-11-28-updater-dashboard-design.md`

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
- Каждая задача заканчивается зелёным тестом и отдельным коммитом.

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
    api/{response,client}.ts
    ssh/{types,client,fingerprint,keys,connection}.ts
    discovery/
      parsers/{os-release,compose,docker,systemd,git,apt}.ts
      {types,environment,compose,containers,systemd,git,strategy,candidates,persist,index}.ts
    updaters/{types,docker,compose,git,systemd,container,index}.ts
    apt/{types,parsers,check,apply}.ts
    jobs/{types,queue,worker,execute,log-writer,bus,scheduler,retention}.ts
    views/{overview,server-detail,service-detail,jobs}.ts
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
- Test: `tests/unit/config.test.ts`, `vitest.config.ts`, `tests/setup.ts`

**Interfaces:**
- Produces: `loadEnv(source?: NodeJS.ProcessEnv): AppEnv`; `AppEnv` (`adminPassword`, `sessionSecret`, `databasePath`, `keysDir`, `timezone`, `cookieSecure`, `port`, `logLevel`, `migrationsDir`).
- Produces: `ErrorCode` union and `class UpdaterError extends Error { code: ErrorCode }`. Обязательные коды: `CONFIG_INVALID`, `VALIDATION_ERROR`, `UNAUTHORIZED`, `RATE_LIMITED`, `CSRF_REJECTED`, `NOT_FOUND`, `SSH_CONNECT_FAILED`, `SSH_AUTH_FAILED`, `HOST_KEY_UNCONFIRMED`, `HOST_KEY_MISMATCH`, `KEY_NOT_FOUND`, `KEY_PERMISSIONS`, `KEY_DECRYPT_FAILED`, `COMMAND_TIMEOUT`, `COMMAND_FAILED`, `GIT_DIRTY`, `GIT_DIVERGED`, `GIT_PULL_FAILED`, `BUILD_FAILED`, `RESTART_FAILED`, `COMPOSE_PULL_FAILED`, `COMPOSE_UP_FAILED`, `COMPOSE_CONFIG_FAILED`, `SUDO_REQUIRED`, `APT_LOCKED`, `APT_FAILED`, `SYSTEMD_RESTART_FAILED`, `APPLY_NOT_SUPPORTED`, `SERVICE_ENABLED`, `JOB_NOT_CANCELLABLE`, `NOT_IMPLEMENTED`, `INTERNAL`.
- Produces: `createLogger(level: string): Logger`.
- Produces: `GET /api/health` → `{status:"ok"}` (до Task 2 без проверки БД).

- [ ] **Step 1: Создать манифест и установить зависимости.**

`package.json` scripts: `dev`, `build`, `start`, `lint` (`eslint .`), `typecheck` (`tsc --noEmit`), `test` (`vitest run`), `test:e2e` (`playwright test`), `db:generate` (`drizzle-kit generate`), `format`, `format:check`.

Зависимости: `next@16.4.6`, `react@19.3.1`, `react-dom@19.3.1`, `drizzle-orm@0.45.4`, `better-sqlite3@13.2.0`, `ssh2@1.17.0`, `jose@6.2.18`, `zod@4.6.7`, `pino@10.4.0`, `nanoid@6.0.2`, `yaml@2.9.1`, `@tanstack/react-table@9.3.1`, `react-hook-form@7.92.0`, `@hookform/resolvers`, `next-themes`, `sonner`, `lucide-react`, `class-variance-authority`, `clsx`, `tailwind-merge`, `ansi_up`.
Dev: `typescript`, `@types/node`, `@types/react`, `@types/react-dom`, `@types/better-sqlite3`, `@types/ssh2`, `tailwindcss@4.3.5`, `@tailwindcss/postcss@4.3.5`, `eslint`, `eslint-config-next@16.4.6`, `prettier`, `prettier-plugin-tailwindcss`, `vitest@5.1.2`, `vite-tsconfig-paths`, `@playwright/test@1.65.1`, `drizzle-kit@0.31.11`, `tsx`, `shadcn@4.23.1`.

- [ ] **Step 2: Написать падающий тест конфигурации.**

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

- [ ] **Step 3: Запустить тест и убедиться, что он падает.**

Run: `npx vitest run tests/unit/config.test.ts`  
Expected: FAIL — module `@/lib/config/env` not found.

- [ ] **Step 4: Реализовать конфиг, ошибки, логгер, layout и health.**

`next.config.ts`: `output: "standalone"`, `poweredByHeader: false`, `serverExternalPackages: ["better-sqlite3", "ssh2"]`, security headers (`CSP` с `'unsafe-inline'` для Next bootstrap, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`). `DATABASE_PATH`/`KEYS_DIR` — абсолютные пути; `COOKIE_SECURE` парсится строго как `true/false`; `PORT` 1–65535; `LOG_LEVEL` из pino.

`/api/health` должен иметь `export const dynamic = "force-dynamic"` и возвращать `{status:"ok"}`. Проверка БД будет добавлена в Task 2.

- [ ] **Step 5: Проверить тест и сборку.**

Run: `npx vitest run tests/unit/config.test.ts && npm run build`  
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
- Create: `src/lib/domain/settings.ts` (`Settings`, `DEFAULT_SETTINGS`)
- Create: `drizzle.config.ts`, `drizzle/0000_*.sql`, `drizzle/meta/*`
- Modify: `src/app/api/health/route.ts`
- Create: `src/lib/health.ts`
- Test: `tests/helpers/db.ts`, `tests/integration/db/servers.test.ts`, `tests/integration/db/settings.test.ts`

**Interfaces:**
- Produces: `createDb(filename: string): Database`; `getDb(): Database`; `migrateDatabase(db, folder): void`; `Database`.
- Produces: `servers` table with all fields из спецификации **плюс** `lastCheckAt INTEGER NULL` и `lastAptCheckAt INTEGER NULL` (нужны планировщику; spec подразумевает «последняя проверка»).
- Produces: `NewServerInput` (`name`, `host`, `port?` default 22, `username`, `keyFile`, `hostKeyFingerprint`, `tags?` default `[]`), `ServerRow = InferSelectModel<typeof servers>`.
- Produces: `createServer(db, input: NewServerInput): ServerRow`, `getServer(db, id)`, `listServers(db)`, `updateServer(db, id, patch)`, `setServerFingerprint(db, id, fingerprint)`, `updateServerDiscovery(db, id, info)`, `updateServerStatus(db, id, {status, lastSeenAt?, lastError?})`, `setServerCheckTimes(db, id, {lastCheckAt?, lastAptCheckAt?})`, `deleteServer(db, id)`.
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
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/integration/db/servers.test.ts tests/integration/db/settings.test.ts`  
Expected: FAIL — missing schema/repositories.

- [ ] **Step 3: Реализовать схему и репозитории.**

Все таблицы из spec 6.1–6.8. `servers` — `UNIQUE(host, port, username)`; `services` — `UNIQUE(serverId, type, identifier)`, FK cascade; `jobs.serviceId` — `ON DELETE SET NULL`; `job_logs`/`package_updates` — составные PK; индексы из spec. `settings` хранит JSON-строки, `getSettings` мержит `DEFAULT_SETTINGS` и валидирует `settingsSchema`.

`tests/helpers/db.ts`: создаёт `better-sqlite3(":memory:")`, включает `foreign_keys`, применяет `migrate` из `drizzle/`. `migrateDatabase` использовать и в runtime.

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
- Create: `src/lib/domain/service-config.ts`, `src/lib/domain/service.ts`, `src/lib/domain/types.ts`, `src/lib/domain/command.ts`
- Create: `src/lib/db/repositories/services.ts`, `checks.ts`, `packages.ts`
- Test: `tests/unit/domain/service-config.test.ts`, `tests/integration/db/services.test.ts`, `tests/integration/db/packages.test.ts`

**Interfaces:**
- Produces: `ComposeConfig`, `GitConfig`, `SystemdConfig`, `ContainerConfig`, `ServiceConfig`, `serviceConfigSchema(type)`, `parseServiceConfig(type, value)`.
- Produces: `Service` — discriminated union по `type`, где `config` уже распарсен; `ServiceRow = InferSelectModel<typeof services>`; `hydrateService(row): Service`.
- Produces: `ServiceCandidate` (domain-кандидат для scan и upsert) и `CheckResult` (`status`, `currentVersion`, `availableVersion`, `updateAvailable`, `details`, `errorCode?`, `errorMessage?`) — типы живут в `src/lib/domain/types.ts`.
- Produces: `listServicesByServer(db, serverId, filter?)`, `getService(db, id): Service`, `getServiceRow`, `upsertDiscoveredService(db, serverId, candidate, now): {service: Service; created: boolean}`, `markMissingServices(db, serverId, seen, now): number`, `updateServiceConfig(db, id, config)`, `setServiceState(db, id, state)`, `updateServiceCheck(db, serviceId, result: CheckResult, checkedAt)`, `deleteServiceIfNotEnabled(db, id)`, `listEnabledServices(db, serverId)`.
- Produces: `insertServiceCheck`, `listServiceChecks`, `deleteServiceChecksBefore`.
- Produces: `replacePackageUpdates(db, serverId, rows, checkedAt)`, `listPackageUpdates(db, serverId)`, `updatePackageCheckTimes(db, serverId, {packagesCheckedAt, lastAptCheckAt})`.
- Produces: `assertSafeAbsolutePath(value, field): string`, `shellQuote(value): string`.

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
expect(shellQuote("a'b;$(id)")).toBe("'a'\\''b;$(id)'");
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/domain/service-config.test.ts tests/integration/db/services.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать схемы и репозитории.**

`assertSafeAbsolutePath` требует `path.isAbsolute`, отсутствие `\0`, и нормализованный путь без `..`; `shellQuote` — POSIX single-quote escaping. `ComposeConfig.configFiles` — минимум 1 абсолютный путь; `GitConfig.repoPath` — абсолютный; `SystemdConfig.unit` — непустой; `ContainerConfig` — оба поля непустые.

`upsertDiscoveredService`:
- новый → `state='discovered'`;
- существующий `discovered`/`missing` → обновить `path` и `config`, `missing` → `discovered`;
- `enabled`/`disabled`/`ignored` → обновить только `path`, `name` и `config` не трогать;
- `markMissingServices` переводит `discovered`/`enabled`/`disabled` в `missing`, `ignored` не трогает.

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
- Create: `src/lib/domain/job.ts` (`JobKind`, `JobStatus`, `JobResult`, `CreateJobInput`)
- Create: `src/lib/db/repositories/jobs.ts`, `logs.ts`
- Create: `src/lib/jobs/types.ts`, `queue.ts`
- Test: `tests/integration/db/jobs.test.ts`, `tests/integration/jobs/queue.test.ts`

**Interfaces:**
- Produces: `JobKind = "scan" | "check" | "apply" | "apt_check" | "apt_apply"`; `JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted"`; `JobResult = { status: "succeeded" | "failed" | "cancelled" | "interrupted"; exitCode?: number; errorCode?: ErrorCode; errorMessage?: string; finishedAt: number }`.
- Produces: `createJob(db, input: CreateJobInput): JobRow`, `createBatch(db, inputs: CreateJobInput[]): {batchId: string; jobs: JobRow[]}`, `getJob`, `listJobs(db, filter: {status?; kind?; serverId?; batchId?}, page): {rows: JobRow[]; total: number}`, `claimNextJob(db, {activeServers, now}): JobRow | null`, `finishJob(db, id, result: JobResult)`, `recoverRunningJobs(db, now): number`, `hasActiveJobForService`, `hasActiveJobForServer`, `cancelQueuedJob`, `countRunningJobs`.
- Produces: `appendJobLog(db, jobId, entry): number` (seq), `listJobLogsAfter(db, jobId, afterSeq, limit)`, `getMaxLogSeq`, `getJobLogText(db, jobId): string`, `deleteJobLogsBefore(db, before)`, `deleteJobsBefore(db, before)`.
- Produces: `CreateJobInput` (`kind: JobKind`, `serverId`, `serviceId?`, `batchId?`, `createdBy?`).

- [ ] **Step 1: Написать падающий тест очереди.**

```ts
const a = createJob(db, { kind: "check", serverId: s1.id, createdBy: "user" });
const b = createJob(db, { kind: "check", serverId: s1.id, createdBy: "user" });
const c = createJob(db, { kind: "check", serverId: s2.id, createdBy: "user" });
expect(claimNextJob(db, { activeServers: new Set(), now: 1 })?.id).toBe(a.id);
expect(claimNextJob(db, { activeServers: new Set([s1.id]), now: 2 })?.id).toBe(c.id);
finishJob(db, a.id, { status: "succeeded", finishedAt: 3 });
expect(getJob(db, a.id)?.status).toBe("succeeded");
expect(recoverRunningJobs(db, 4)).toBe(1);
expect(getJob(db, c.id)?.status).toBe("interrupted");
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/integration/jobs/queue.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать очередь и логи.**

`claimNextJob` — транзакция: выбрать `queued` по `createdAt`, пропустить серверы из `activeServers` и серверы с `running`-задачей, первого подходящего перевести в `running` с `startedAt`. `createBatch` создаёт один `batchId` для всех. `recoverRunningJobs` переводит `running` → `interrupted`, `finishedAt=now`. `appendJobLog` сам вычисляет `seq = max+1`, вставляет строку и увеличивает `jobs.logBytes`.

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
- Create: `src/lib/api/response.ts`
- Create: `src/app/api/auth/login/route.ts`, `logout/route.ts`
- Create: `src/app/(auth)/login/page.tsx`, `login-form.tsx`
- Create: `src/proxy.ts`
- Test: `tests/unit/auth/password.test.ts`, `session.test.ts`, `rate-limit.test.ts`, `origin.test.ts`

**Interfaces:**
- Produces: `verifyPassword(input, expected): boolean` (SHA-256 + `timingSafeEqual`), `createSessionToken(secret): Promise<string>`, `verifySessionToken(token, secret): Promise<boolean>`, `SESSION_COOKIE = "updater_session"`, `sessionCookieOptions(secure)`.
- Produces: `class LoginRateLimiter { isBlocked(ip): boolean; recordFailure(ip): void; reset(ip): void }`.
- Produces: `assertSameOrigin(request: Request): void`, `requireSession(request): Promise<void>`.
- Produces: `jsonOk`, `jsonError(code, message, status)`, `toErrorResponse(error)`.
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
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/auth`  
Expected: FAIL.

- [ ] **Step 3: Реализовать auth.**

Login: JSON `{password}`; IP из `x-forwarded-for` (первый адрес) или `"local"`; при блокировке — 429; неверный пароль — 401 и `recordFailure`; успех — cookie + `{ok:true}`. Logout — удалить cookie.

`proxy.ts` (Next.js 16, не `middleware.ts`): matcher `/((?!_next/static|_next/image|favicon.ico).*)`; публичные `/login`, `/api/auth/login`, `/api/health`; для API без сессии — 401 JSON, для страниц — redirect `/login?next=<path>`. JWT проверяется через `jose` (Edge-compatible).

`assertSameOrigin`: для `POST/PUT/PATCH/DELETE` требовать `Origin`; `new URL(origin).host === request.headers.get("host")`; иначе `UpdaterError("CSRF_REJECTED")`.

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
expect(t("en", "jobs.count", { count: 2 })).toBe("2 jobs");
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/i18n`  
Expected: FAIL.

- [ ] **Step 3: Реализовать i18n и shell.**

Словари — плоские ключи (`nav.overview`, `servers.add`, `jobs.count`, `errors.GIT_DIRTY`, ...). `t` поддерживает `{name}`; для `count` — простые формы RU/EN, достаточные для UI. `getLocale` читает cookie, иначе `getSettings(db).locale`, иначе `ru`.

Установить shadcn: `npx shadcn@4.23.1 init -d`, затем `npx shadcn@4.23.1 add button card input label table badge dialog dropdown-menu select tabs textarea checkbox alert separator skeleton sonner`. Подключить `next-themes` и `sonner` в `providers.tsx`. `lang` в `<html>` берётся из locale. Перенести все подписи login из Task 5 в `messages/ru.json` и `en.json`; login-форма берёт их через `useI18n`.

`src/app/layout.tsx`, `src/app/(dashboard)/layout.tsx` и dashboard-страницы помечаются `export const dynamic = "force-dynamic"`: они читают env/БД/cookie, и без этого `next build` попытается выполнить `getLocale` статически.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/i18n && npm run build`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/messages src/lib/i18n src/components src/app/layout.tsx src/app/'(dashboard)' src/app/'(auth)'/login/login-form.tsx package.json package-lock.json components.json tests
git commit -m "feat: add RU/EN i18n, theme, and dashboard shell"
```

---

## Task 7: SSH Executor, Host Key TOFU, Key Files

**Files:**
- Create: `src/lib/ssh/types.ts`, `client.ts`, `connection.ts`, `fingerprint.ts`, `keys.ts`
- Test: `tests/unit/ssh/fingerprint.test.ts`, `keys.test.ts`, `tests/integration/ssh/client.test.ts`, `tests/helpers/ssh-server.ts`

**Interfaces:**
- Produces: `RemoteExecutor` (`exec(command, opts?): Promise<ExecResult>`, `stream(command, sink, opts?): Promise<ExecResult>`, `readFile(path, maxBytes?): Promise<string>`, `isRoot: boolean`, `close(): void`), `ExecResult` (`stdout`, `stderr`, `code`), `ExecOptions` (`timeoutMs?`, `maxBytes?`), `ExecContext` (`{executor, isRoot, arch, log, timeoutMs, signal: AbortSignal}`), `LogSink` (`info`, `stdout`, `stderr`, `command`), `ServerConnectionInput` (`host`, `port`, `username`, `keyFile`), `KeyFile` (`name`, `size`, `modifiedAt`).
- Produces: `connectServer(server: ServerConnectionInput & {hostKeyFingerprint: string}, deps: {keysDir: string; connectTimeoutMs?: number}, signal?: AbortSignal): Promise<{executor: RemoteExecutor; fingerprint: string}>`.
- Produces: `probeServer(input: ServerConnectionInput, deps: {keysDir: string; connectTimeoutMs?: number}): Promise<{fingerprint: string}>` — принимает любой host key, ничего не сохраняет.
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
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/ssh tests/integration/ssh`  
Expected: FAIL.

- [ ] **Step 3: Реализовать SSH-слой.**

`connectServer`: `ssh2.Client`, `hostVerifier` сравнивает fingerprint, `privateKey` читается из `resolveKeyPath`; ключ с парольной фразой → `KEY_DECRYPT_FAILED`; `readyTimeout`; после `ready` выполнить `id -u` и установить `isRoot`. `exec`/`stream` запускают команду через `bash -lc <shellQuote(command)>`, пишут stdout/stderr в `LogSink` (для stream), ограничивают вывод, таймаут → `COMMAND_TIMEOUT`, закрывают канал. `readFile` — SFTP с лимитом.

`resolveKeyPath`: `realpath`, путь внутри `KEYS_DIR`, обычный файл; отсутствие/выход за `KEYS_DIR` → `KEY_NOT_FOUND`, небезопасные права → `KEY_PERMISSIONS`. `probeServer` использует `hostVerifier: () => true` и возвращает fingerprint только после `ready`.

`tests/helpers/ssh-server.ts`: `ssh2.Server` с ed25519 host key, принимает publickey, отвечает по `handler(command, stream)`; экспортирует `port`, `hostKey`, `fingerprint`, `close`.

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
- Produces: `ScanResult`, `FileProbe` (`exists`, `read`), `inferGitConfig(probe, repo, restartTarget): Promise<GitConfig>`, `buildComposeRestartCommand(config): string`.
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
- Create: `src/lib/discovery/environment.ts`, `compose.ts`, `containers.ts`, `systemd.ts`, `git.ts`, `candidates.ts`, `persist.ts`, `file-probe.ts`, `index.ts`
- Test: `tests/unit/discovery/candidates.test.ts`, `tests/integration/discovery/scan.test.ts`

**Interfaces:**
- Consumes: `RemoteExecutor`, `ExecContext`, parsers, `inferGitConfig`.
- Produces: `scanServer(ctx: ExecContext, options: {scanRoots: string[]; scanMaxDepth: number}): Promise<ScanResult>`.
- Produces: `persistScanResult(db, serverId, result, now): {created: number; updated: number; missing: number}`.
- Produces: `buildCandidates(input: {compose; containers; systemd; git}): ServiceCandidate[]` — чистая функция дедупликации.
- Produces: `executorFileProbe(ctx: ExecContext): FileProbe` — `exists` через `test -e` с `shellQuote`, `read` через `executor.readFile`.

- [ ] **Step 1: Написать падающие тесты дедупликации и частичного скана.**

```ts
const candidates = buildCandidates({ compose: [composeAt("/srv/app")], containers: [containerInCompose], systemd: [unitIn("/srv/app")], git: [repoAt("/srv/app")] });
expect(candidates).toHaveLength(1);
expect(candidates[0].type).toBe("compose");

const result = await scanServer(fakeCtx({ fail: [/docker compose ls/] }), { scanRoots: ["/srv"], scanMaxDepth: 4 });
expect(result.warnings.join(" ")).toMatch(/compose/i);
expect(result.candidates).toEqual([]);
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/discovery/candidates.test.ts tests/integration/discovery/scan.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать scan.**

`scanServer` выполняет шаги spec 7.1 одной сессией, каждый шаг обёрнут в try/catch с warning; `LC_ALL=C`, таймауты, лимиты вывода. Compose: `docker compose ls --all --format json`; workdir = `dirname` первого config file; `config --format json`, fallback — SFTP+YAML. Systemd: `list-units` + `show`; фильтр `/usr`, `/lib`, `/etc`. Git: `find` по roots; метаданные; `inferGitConfig`. Dedup: compose владеет workdir; systemd внутри git → restart-цель git; compose-label контейнеры пропускаются; дубликаты путей схлопываются.

`persistScanResult` обновляет `servers` (os/docker/compose/systemd/apt/lastSeenAt/status=online), делает upsert кандидатов и `markMissingServices`.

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

**Interfaces:**
- Produces: `ApplyResult`, `CommandPreview`, `UpdateStrategy`:
  `type: ServiceType`; `check(ctx, service)`, `apply(ctx, service, log)`, `preview(service): CommandPreview[]`; использует `CheckResult` из Task 3.
- Produces: `strategyFor(service: Service): UpdateStrategy`; для compose возвращает compose-стратегию.
- Produces: `inspectImages(ctx, images, arch?): Promise<ImageCheckResult>`; `getRemoteDigest(ctx, image, arch)`, `getLocalDigests(ctx, image)`.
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
expect(result.details.images[0].remoteDigest).toBe("sha256:amd64digest");
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/updaters`  
Expected: FAIL.

- [ ] **Step 3: Реализовать Docker helpers и compose check.**

`FakeExecutor` реализует `RemoteExecutor`, матчит команды по regex/string и записывает их; `FakeLogSink` хранит записи.

`inspectImages`: архитектура через `docker info`; локальные `RepoDigests`; удалённый `docker manifest inspect --verbose`; при ошибке registry — `unknown`, не «нет обновлений». Compose images получать через `docker compose ... config --format json`; build-сервисы проверять git-behind. `previewCompose` возвращает точные команды с `-p`, `-f`, `--project-directory`; всё квотируется. Метод `apply` у compose-стратегии до Task 14 — заглушка, возвращающая `APPLY_NOT_SUPPORTED`.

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

Git check: fetch, status, rev-list, log (≤50), `rev-parse`; no upstream/detached → `unknown`. Systemd: `systemctl show`; repoPath → git-behind; updateCommand without repo → `unknown`; apply: repoPath → dirty/pull, иначе updateCommand (обязателен), затем restart; после — `is-active`/`status -n 5`. Container: Docker digest check, apply запрещён.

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

`POST /api/servers` требует подтверждённый `hostKeyFingerprint`; создаёт запись. `PATCH` с изменением `host`/`port` без fingerprint сбрасывает fingerprint в `NULL` и возвращает `{requiresFingerprint:true}`; `confirm` сохраняет. `probe` не пишет в БД. `DELETE` каскадный, UI предупреждает. `GET /api/keys` возвращает только имена/размеры, не содержимое.

UI: таблица с поиском/тегами; диалог добавления: поля → «Проверить SSH» → fingerprint → «Подтвердить и сохранить». Пока fingerprint не подтверждён, сервер не создаётся.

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
- Produces: `JobLogWriter` (`system`, `command`, `stdout`, `stderr`; реализует `LogSink`), `JobLogBus` (`publish`, `subscribe`, `publishEnd`), `JobLogEntry`.
- Produces: `JobWorker` (`start`, `stop`, `cancel(jobId)`), `startRuntime(): Promise<AppRuntime>`, `getRuntime()`.
- Produces: `executeJob(deps: JobDeps, job, log): Promise<void>`; `JobDeps` injects `db`, `connect`, `scanServer`, `strategyFor`.
- Produces: `POST /api/servers/[id]/scan`, `POST /api/servers/[id]/check`, `GET /api/jobs`, `GET /api/jobs/[id]`.

- [ ] **Step 1: Написать падающие тесты worker и усечения лога.**

```ts
const log = new JobLogWriter(db, job.id, bus, 20, () => 1);
log.stdout("1234567890");
log.stdout("abcdefghij");
log.stdout("after-limit");
expect(getJobLogText(db, job.id)).toContain("[log truncated]");

const worker = new JobWorker({ db, deps: fakeDeps, settings: { globalConcurrency: 1 }, run: (job) => fakeRun(job) });
// два job на разных серверах: второй не стартует, пока первый running
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/jobs/log-writer.test.ts tests/integration/jobs/worker.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать runtime/worker.**

`startRuntime`: `loadEnv` → `getDb` → `migrateDatabase` → `recoverRunningJobs` → `startWorker`. Scheduler и retention подключаются в Task 17. `instrumentation.ts` вызывает только для `NEXT_RUNTIME === "nodejs"` и не в `phase-production-build`; singleton в `globalThis`.

Worker: цикл 1 с; глобальный лимит из настроек; `claimNextJob` с `activeServers`; на задачу — `AbortController`, таймаут по kind, `JobLogWriter`; `executeJob`; ошибки маппятся в `failed`; `finishJob`; `bus.publishEnd`. `cancel` разрешён только для `scan/check/apt_check`; `apply` → `JOB_NOT_CANCELLABLE`.

`executeJob`:
- `scan`: connect → `scanServer` → `persistScanResult`.
- `check` (serviceId null): connect → все `enabled` сервисы → `strategyFor(...).check` → `updateServiceCheck`; ошибки отдельных сервисов логируются, job остаётся succeeded; `setServerCheckTimes({lastCheckAt})` в `finally`, включая ошибку подключения, чтобы планировщик не повторял задачу каждую минуту.
- `check` (serviceId): один сервис.
- `apply`/`apt_*`: заглушки `NOT_IMPLEMENTED` до Task 14/16.
- При подключении обновлять `servers.status`/`lastSeenAt`/`lastError`.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/jobs tests/integration/jobs`  
Expected: PASS; recovery, лимит, сериализация, truncation.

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
- Produces: `applyCompose(ctx, service, log): Promise<ApplyResult>`, `applyGit`, `applySystemd`; `preview` уже в `UpdateStrategy`.
- Produces: `POST /api/services/[id]/apply`, `GET /api/services/[id]/preview`, `POST /api/services/preview`.
- Produces: `executeApply(deps, job, log)`; после успеха — `service.lastAppliedAt` и best-effort check.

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
}), composeService, new FakeLogSink());
expect(result.success).toBe(true);
expect(fakeCtx.commands.map(String).join("\n")).toMatch(/pull[\s\S]*build[\s\S]*up -d/);

const bad = await strategyFor(gitService).apply(fakeCtx({ status: " M file" }), gitService, new FakeLogSink());
expect(bad).toMatchObject({ success: false, errorCode: "GIT_DIRTY" });
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/updaters/apply.test.ts tests/integration/jobs/apply.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать apply.**

Compose: git dirty → `GIT_DIRTY`; pull fail → `GIT_DIVERGED`/`GIT_PULL_FAILED`; pull/build fail → не делать `up`; `up` fail → `COMPOSE_UP_FAILED`; `ps` best-effort. Git: валидировать `restartCommand` до изменений; dirty; pull; build; restart; status. Systemd: repoPath → git pull, иначе `updateCommand`; пусто → `CONFIG_INVALID`; restart; `is-active`/`status`. `preview` возвращает точные команды.

API `apply` проверяет `state === "enabled"`, отсутствие активной задачи; создаёт job. `preview` доступен для любого сервиса.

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
- Produces: `JobLogViewer` (EventSource, autoscroll toggle, ANSI), `JobTable`, `JobStatusBadge`.

- [ ] **Step 1: Написать падающий SSE-тест.**

```ts
await appendJobLog(db, job.id, { stream: "stdout", chunk: "one\n", createdAt: 1 });
await appendJobLog(db, job.id, { stream: "stderr", chunk: "two\n", createdAt: 2 });
const response = await GET(new Request(`http://local/api/jobs/${job.id}/logs`, { headers: { "Last-Event-ID": "1" } }), { params: Promise.resolve({ id: job.id }) });
const reader = response.body!.getReader();
const text = new TextDecoder().decode((await reader.read()).value);
expect(text).toContain("two");
expect(text).not.toContain("one");
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/integration/api/sse.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать SSE и страницы.**

SSE: `runtime="nodejs"`, backlog после `Last-Event-ID`/`?after`, live через `JobLogBus`, heartbeat `: ping\n\n`, `event: end` при завершении, `X-Accel-Buffering: no`. Download — `text/plain` с `Content-Disposition`. Cancel — только `scan/check/apt_check`; `apply` → 409. Retry — новый job с теми же полями для `failed/interrupted/cancelled`.

UI: список с фильтрами/пагинацией (включая `batchId`); страница задания: статус, длительность, ошибка, лог, скачивание, повтор. Если `logBytes > 0`, но строк лога нет — показать «Логи истекли». ANSI — `ansi_up`, обязательно экранировать HTML.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/integration/api/sse.test.ts tests/unit/jobs/ansi.test.ts && npm run build`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/app/api/jobs src/components/jobs src/lib/views/jobs.ts src/app/'(dashboard)'/jobs tests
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
- Produces: `AptCheckResult` (`packages: PackageUpdateInfo[]`, `rebootRequired: boolean`, `errorCode?`, `errorMessage?`), `checkApt(ctx): Promise<AptCheckResult>`, `applyApt(ctx): Promise<{success; errorCode?}>`, `previewApt(ctx: {isRoot: boolean}): CommandPreview[]`.
- Produces: `POST /api/servers/[id]/apt/check`, `POST /api/servers/[id]/apt/apply`, `GET /api/servers/[id]/apt/preview`, `GET /api/servers/[id]/packages`.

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

`apt_check` job: сохранить `package_updates`, `packagesCheckedAt`, `lastAptCheckAt`, `rebootRequired`; `apt_apply`: apply → recheck. При ошибке check job failed, но `lastAptCheckAt` обновить, чтобы планировщик не спамил.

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
- Modify: `src/lib/runtime.ts`, `src/lib/db/repositories/servers.ts` (если нужны запросы)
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
// повторный вызов сразу — пусто; после +6h+jitter — снова check
expect(runRetention(db, now + 100 * DAY, settings)).toEqual({ logs: 1, jobs: 1, checks: 1 });
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/jobs/scheduler.test.ts tests/unit/jobs/retention.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать планировщик и retention.**

Scheduler tick 60 с; для каждого сервера due по `lastCheckAt`/`lastAptCheckAt` + interval + `hash(server.id) % interval`; пропускать при активной задаче того же kind; создавать job с `createdBy="scheduler"`. Retention: удалить логи старше `jobLogRetentionDays`, jobs старше `jobRetentionDays`, checks старше `checkRetentionDays`; запускать при старте и раз в 24 ч.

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
- Produces: `getServerDetail(db, serverId): Promise<ServerDetail>` (`server`, `services`, `packages`, `found`, `jobs`, `fingerprint`).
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

Шапка: статус, ОС, Docker/Compose, lastSeen, «Сканировать», «Проверить всё», «Проверить пакеты». Вкладки через `searchParams` (Next 16: `await searchParams`). «Найдено» — discovered, кнопки «Включить», «Игнорировать», «Настроить». «Пакеты» — таблица + reboot-баннер + «Обновить пакеты». «История» — jobs сервера. «Настройки» — форма, fingerprint, удаление с подтверждением.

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
- Produces: `ApplyConfirmDialog` — показывает preview-команды, предупреждение об отсутствии отката, список для bulk; прогресс bulk — по `batchId` через `GET /api/jobs?batchId=...`.

- [ ] **Step 1: Написать падающий тест bulk и валидации конфига.**

```ts
const res = await POSTBulk({ action: "apply", ids: [containerService.id] });
expect(res.status).toBe(409);
const ok = await POSTBulk({ action: "check", ids: [gitService.id, composeService.id] });
expect(ok.body.batchId).toBeTruthy();
expect(ok.body.jobs).toHaveLength(2);
expect(serviceConfigSchema("git").safeParse({ repoPath: "relative" }).success).toBe(false);
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/integration/api/bulk.test.ts tests/unit/validation/service.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать страницу и bulk.**

Редактор по типу (compose/git/systemd/container); container — read-only с пояснением. Валидация через общий `serviceConfigSchema`; сохранение `PATCH /api/services/[id]`. Кнопки «Проверить»/«Обновить»; preview перед apply; bulk создаёт задачи с общим `batchId`, дедуплицирует активные, лимит 100; после запуска показывать прогресс по batch (опрос `GET /api/jobs?batchId=...`). Удаление разрешено только для не-enabled. Все кнопки apply заблокированы для `container` и `missing`.

- [ ] **Step 4: Проверить.**

Run: `npx vitest run tests/unit/views tests/unit/validation tests/integration/api/bulk.test.ts && npm run build`  
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/views src/lib/validation src/components/services src/app/'(dashboard)'/services src/app/api/services tests
git commit -m "feat: add service detail, config editor, preview, and bulk actions"
```

---

## Task 20: Overview, Settings and Check-All

**Files:**
- Create: `src/lib/views/overview.ts`
- Create: `src/components/dashboard/StatsCards.tsx`, `RecentJobs.tsx`
- Create: `src/components/settings/SettingsForm.tsx`
- Modify: `src/app/(dashboard)/page.tsx`, `settings/page.tsx`
- Create: `src/app/api/servers/check-all/route.ts`, `src/app/api/settings/route.ts`
- Test: `tests/unit/views/overview.test.ts`, `tests/unit/validation/settings.test.ts`, `tests/integration/api/check-all.test.ts`

**Interfaces:**
- Produces: `getOverviewData(db, now): Promise<OverviewData>` (counts, servers, recentJobs, lastCheck).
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
```

- [ ] **Step 2: Запустить и убедиться в падении.**

Run: `npx vitest run tests/unit/views/overview.test.ts tests/unit/validation/settings.test.ts tests/integration/api/check-all.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Реализовать обзор и настройки.**

Обзор: карточки (онлайн/офлайн, обновления, активные задачи, последняя проверка), таблица серверов с быстрыми «Сканировать»/«Проверить», лента задач, «Проверить все серверы» (создаёт `check` для каждого сервера и `apt_check` при `aptAvailable`). Settings: интервал, concurrency, scan roots, depth, retention, log max, locale, timezone; серверная валидация; настройки видны планировщику без рестарта (кроме TZ).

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
- Create: `playwright.config.ts`, `tests/e2e/global-setup.ts`, `tests/e2e/mock-ssh.ts`, `tests/e2e/auth.spec.ts`, `server.spec.ts`, `updates.spec.ts`, `i18n.spec.ts`
- Modify: `.env.example`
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

E2E: mock SSH на `ssh2.Server`, фиксированные ответы для os/docker/compose/systemd/git/apt; отдельная временная SQLite; `KEYS_DIR` с ключом 0600; `COOKIE_SECURE=false`; сценарии: login/rate limit, add server + fingerprint, scan → enable → check → apply → live log, bulk, RU/EN. Reset DB в global setup.

README: `.env`, генерация секретов, `chmod 600 keys/*`, `chown 1001:1001 data keys`, `docker compose up -d --build`, Caddy на `192.168.1.110`, backup `sqlite3 ./data/updater.db ".backup ..."`, восстановление, отсутствие auto-rollback, тесты.

CI: Node 22, `npm ci`, `format:check`, `lint`, `typecheck`, `test`, `build`, `docker build`; отдельный job E2E с Chromium.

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
```
Expected: всё зелёное; healthcheck контейнера проходит; E2E-сценарии проходят.

- [ ] **Step 5: Commit.**

```bash
git add Dockerfile docker-compose.yml .dockerignore README.md .github playwright.config.ts tests/e2e .env.example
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
