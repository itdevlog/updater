# Updater — веб-дашборд для обновления серверов и сервисов

**Дата:** 2026-11-28
**Статус:** утверждена 2026-11-28

## 1. Цель

Создать self-hosted веб-дашборд для централизованного контроля и запуска обновлений примерно 20 локальных VPS и работающих на них сервисов.

Инструмент должен отвечать на вопросы «что можно обновить», «что уже обновлено» и «что пошло не так», а применение обновлений выполнять по явному действию администратора с живыми логами и историей.

## 2. Пользователь и сценарий

Единственный администратор инфраструктуры. Типичный сценарий:

1. Добавляет сервер: host, port, пользователь, SSH-ключ из примонтированной папки.
2. Подтверждает SSH fingerprint.
3. Запускает сканирование и получает список найденных сервисов.
4. Включает нужные сервисы и при необходимости правит команды обновления.
5. Периодически смотрит, где есть обновления; проверка также идёт по расписанию.
6. Выборочно или массово применяет обновления и наблюдает за логами.
7. При необходимости повторяет задачу или разбирается по истории.

## 3. Область работ

### Входит в MVP

- Добавление и редактирование серверов, проверка SSH-подключения.
- Проверка SSH host key по модели TOFU с подтверждением fingerprint.
- Сканирование сервера: ОС, Docker, Compose-проекты, контейнеры, systemd-юниты, git-репозитории, apt.
- Реестр сервисов: найденные кандидаты, включение, выключение, игнорирование, редактирование стратегии.
- Проверка обновлений:
  - Docker Compose — сравнение digest образов;
  - git — коммиты позади upstream;
  - systemd — статус и привязанный git-репозиторий;
  - standalone-контейнеры — сравнение digest (только мониторинг);
  - apt — список доступных пакетов и признак необходимой перезагрузки.
- Применение обновлений:
  - Compose — pull + up -d;
  - git — pull --ff-only, build, restart;
  - apt — apt-get upgrade;
  - systemd — перезапуск после обновления привязанного репозитория.
- Очередь задач, ограничения параллелизма, сериализация по серверу.
- Живые логи через SSE, история проверок и задач.
- Массовые действия: проверка и обновление выбранных сервисов, обновление всех сервисов сервера, обновление пакетов сервера.
- Планировщик проверок.
- Авторизация одним администратором.
- Интерфейс на русском и английском.
- Docker-развёртывание одним compose-файлом.

### Не входит в MVP

- Автоматическое применение обновлений по расписанию.
- Автоматический откат при неудаче.
- Применение обновлений standalone-контейнеров (только мониторинг).
- Уведомления в Telegram/email.
- Несколько пользователей и роли.
- RHEL/Alma/Rocky и другие пакетные менеджеры.
- Health-check с блокировкой и откатом.
- Обновление самого дашборда из UI.
- Мобильная версия как отдельный продукт.
- Поддержка SSH-ключей с парольной фразой.

## 4. Архитектура

### 4.1 Общая схема

Одно Next.js-приложение (App Router) с встроенным фоновым воркером. Всё работает в одном Node-процессе и одном Docker-контейнере.

```
Browser
  │ HTTPS (reverse proxy)
  ▼
Next.js
  ├── UI (React Server/Client Components)
  ├── Route handlers / server actions
  ├── Auth (JWT cookie)
  ├── Job queue (SQLite)
  ├── In-process worker ──► ssh2 ──► VPS 1..20
  ├── Scheduler
  └── SQLite (Drizzle ORM)
```

### 4.2 Компоненты

- **UI** — App Router, shadcn/ui, Tailwind CSS, TanStack Table, react-hook-form + zod.
- **API** — route handlers для CRUD, запуска задач и SSE; server actions для форм.
- **Очередь задач** — таблица `jobs`; воркер запускается из `instrumentation.ts`; опрос очереди и захват задачи в транзакции.
- **Исполнитель** — `ssh2`: подключение, host key verification, запуск команд, стриминг stdout/stderr, таймауты.
- **Сканеры** — модули `lib/discovery/*`: `os`, `docker`, `compose`, `containers`, `systemd`, `git`, `apt`.
- **Стратегии** — модули `lib/updaters/*` с единым интерфейсом.
- **Планировщик** — раз в минуту проверяет, каким серверам пора запустить проверку.
- **Хранилище** — SQLite в WAL-режиме, Drizzle ORM, миграции при старте.
- **Логи приложения** — pino в stdout.

### 4.3 Структура репозитория

```
src/
  app/
    (auth)/login/
    (dashboard)/
      page.tsx                 # обзор
      servers/
      services/
      jobs/
      settings/
    api/
      auth/
      servers/
      services/
      jobs/
      settings/
      health/
  components/
    ui/                        # shadcn/ui
    servers/
    services/
    jobs/
    layout/
  lib/
    auth/
    db/
      schema.ts
      repositories/
    ssh/
    discovery/
    updaters/
    jobs/
    settings/
    validation/
  messages/
    ru.json
    en.json
  instrumentation.ts
  proxy.ts                     # Next.js 16: auth guard (бывший middleware)
drizzle/                       # сгенерированные миграции
docs/superpowers/specs/
tests/
  unit/
  integration/
  e2e/
Dockerfile
docker-compose.yml
```

### 4.4 Интерфейс стратегии

```ts
type ServiceType = "compose" | "git" | "systemd" | "container";

interface UpdateStrategy {
  type: ServiceType;
  check(ctx: ExecContext, service: Service): Promise<CheckResult>;
  apply(
    ctx: ExecContext,
    service: Service,
    log: LogSink,
  ): Promise<ApplyResult>;
}
```

`ExecContext` содержит SSH-подключение, сервер, таймауты и `AbortSignal`. `LogSink` пишет чанки в `job_logs` и публикует их подписчикам SSE.

### 4.5 Поток выполнения

1. Пользователь добавляет сервер. Приложение подключается, получает fingerprint и показывает его для подтверждения.
2. Задача `scan` собирает сведения и обновляет реестр найденных сервисов.
3. Пользователь включает нужные сервисы и редактирует стратегии.
4. Задачи `check` и `apt_check` обновляют сведения о доступных обновлениях.
5. Задача `apply` выполняет стратегию, пишет логи и по завершении делает повторную проверку сервиса.
6. Планировщик периодически ставит `check` и `apt_check` в очередь.

## 5. Очередь и надёжность

- Все фоновые операции — записи в `jobs`.
- Глобальный параллелизм — 3 задачи (настраивается).
- На один сервер одновременно выполняется не более одной задачи: mutex в памяти + проверка активных задач в БД.
- Задачи `apply` в MVP нельзя отменить из UI: прерывание apt/сборки опасно. `scan`, `check`, `apt_check` можно отменить — SSH-канал закрывается, задача получает статус `cancelled`. Удалённая команда при этом может продолжить работу; для read-only проверок это безопасно.
- Таймаут задачи: scan — 120 с, check — 300 с, apply — 1800 с, apt — 3600 с. По истечении SSH-канал закрывается, задача получает `failed` с кодом `COMMAND_TIMEOUT`.
- При старте приложения все задачи в статусе `running` переводятся в `interrupted`, автоматически не повторяются. В UI доступна кнопка «Повторить».
- Повторный клик по «Обновить» не создаёт дубликат: проверяется наличие активной задачи для этого сервиса.
- Массовая операция создаёт по задаче на каждый сервис с общим `batchId`; прогресс показывается по batch.
- После успешного `apply` выполняется best-effort повторная проверка сервиса в той же задаче; её ошибка не делает задачу неуспешной.
- Планировщик добавляет детерминированное смещение по каждому серверу, чтобы проверки не запускались все одновременно.

## 6. Модель данных

Все идентификаторы — `TEXT` (nanoid, 21 символ). Время — целое число, epoch milliseconds UTC. Булевы значения — `INTEGER` 0/1. JSON-поля — `TEXT`.

### 6.1 `servers`

| Поле | Тип | Примечание |
|---|---|---|
| `id` | TEXT PK | |
| `name` | TEXT NOT NULL | отображаемое имя |
| `host` | TEXT NOT NULL | IP или DNS |
| `port` | INTEGER NOT NULL DEFAULT 22 | |
| `username` | TEXT NOT NULL | |
| `keyFile` | TEXT NOT NULL | имя файла внутри `KEYS_DIR` |
| `hostKeyFingerprint` | TEXT NULL | SHA256, до подтверждения NULL |
| `tags` | TEXT NOT NULL DEFAULT '[]' | JSON-массив строк |
| `osName` | TEXT NULL | из `/etc/os-release` |
| `osVersion` | TEXT NULL | |
| `dockerVersion` | TEXT NULL | |
| `composeVersion` | TEXT NULL | |
| `systemdAvailable` | INTEGER NOT NULL DEFAULT 0 | |
| `aptAvailable` | INTEGER NOT NULL DEFAULT 0 | |
| `status` | TEXT NOT NULL DEFAULT 'unknown' | `online` / `offline` / `unknown` |
| `lastSeenAt` | INTEGER NULL | |
| `lastError` | TEXT NULL | |
| `packagesCheckedAt` | INTEGER NULL | |
| `rebootRequired` | INTEGER NOT NULL DEFAULT 0 | |
| `createdAt` | INTEGER NOT NULL | |
| `updatedAt` | INTEGER NOT NULL | |

Ограничения: `UNIQUE(host, port, username)`. Индекс по `status`.

`status` обновляется при любом SSH-подключении: `online` при успехе, `offline` при ошибке соединения; до первой проверки — `unknown`.

### 6.2 `services`

| Поле | Тип | Примечание |
|---|---|---|
| `id` | TEXT PK | |
| `serverId` | TEXT NOT NULL FK → servers.id ON DELETE CASCADE | |
| `type` | TEXT NOT NULL | `compose` / `git` / `systemd` / `container` |
| `name` | TEXT NOT NULL | отображаемое имя |
| `identifier` | TEXT NOT NULL | имя проекта / путь репозитория / имя юнита / имя контейнера |
| `path` | TEXT NULL | рабочая папка или путь репозитория |
| `config` | TEXT NOT NULL DEFAULT '{}' | JSON, схема зависит от типа |
| `state` | TEXT NOT NULL DEFAULT 'discovered' | `discovered` / `enabled` / `disabled` / `ignored` / `missing` |
| `status` | TEXT NOT NULL DEFAULT 'unknown' | `ok` / `update_available` / `unknown` / `error` |
| `currentVersion` | TEXT NULL | человекочитаемо |
| `availableVersion` | TEXT NULL | человекочитаемо |
| `updateAvailable` | INTEGER NOT NULL DEFAULT 0 | |
| `lastCheckedAt` | INTEGER NULL | |
| `lastAppliedAt` | INTEGER NULL | |
| `lastError` | TEXT NULL | |
| `createdAt` | INTEGER NOT NULL | |
| `updatedAt` | INTEGER NOT NULL | |

Ограничения: `UNIQUE(serverId, type, identifier)`. Индексы: `(serverId, state)`, `(state, status)`.

`state` описывает жизненный цикл записи; `status` — результат последней проверки. Для `discovered`, `disabled`, `ignored` поле `status` обычно `unknown`.

### 6.3 Конфигурация сервиса (`config` JSON)

```ts
type ComposeConfig = {
  projectName: string;
  configFiles: string[];      // абсолютные пути на сервере
  workdir: string;
  buildServices: string[];    // сервисы с build:
};

type GitConfig = {
  repoPath: string;
  branch: string | null;
  remote: string | null;
  buildCommand: string | null;   // пусто = не собирать
  restartCommand: string | null; // пусто = применение запрещено
  restartKind: "systemd" | "compose" | "custom" | null;
  systemdUnit: string | null;
  composeProject: string | null;
};

type SystemdConfig = {
  unit: string;
  repoPath: string | null;
  updateCommand: string | null;  // пусто и нет repoPath = только мониторинг
};

type ContainerConfig = {
  containerName: string;
  image: string;
};
```

### 6.4 `service_checks`

| Поле | Тип | Примечание |
|---|---|---|
| `id` | TEXT PK | |
| `serviceId` | TEXT NOT NULL FK → services.id ON DELETE CASCADE | |
| `checkedAt` | INTEGER NOT NULL | |
| `status` | TEXT NOT NULL | `ok` / `update_available` / `unknown` / `error` |
| `currentVersion` | TEXT NULL | |
| `availableVersion` | TEXT NULL | |
| `details` | TEXT NOT NULL DEFAULT '{}' | JSON с коммитами, digest, статусом юнита |

Индекс: `(serviceId, checkedAt DESC)`.

### 6.5 `package_updates`

| Поле | Тип | Примечание |
|---|---|---|
| `serverId` | TEXT NOT NULL FK → servers.id ON DELETE CASCADE | |
| `package` | TEXT NOT NULL | |
| `currentVersion` | TEXT NOT NULL | |
| `newVersion` | TEXT NOT NULL | |
| `isSecurity` | INTEGER NOT NULL DEFAULT 0 | |
| `checkedAt` | INTEGER NOT NULL | |

Составной PK: `(serverId, package)`. Индекс по `serverId`.

### 6.6 `jobs`

| Поле | Тип | Примечание |
|---|---|---|
| `id` | TEXT PK | |
| `kind` | TEXT NOT NULL | `scan` / `check` / `apply` / `apt_check` / `apt_apply` |
| `serverId` | TEXT NOT NULL FK → servers.id ON DELETE CASCADE | |
| `serviceId` | TEXT NULL FK → services.id ON DELETE SET NULL | |
| `batchId` | TEXT NULL | группировка массовой операции |
| `status` | TEXT NOT NULL DEFAULT 'queued' | `queued` / `running` / `succeeded` / `failed` / `interrupted` / `cancelled` |
| `createdAt` | INTEGER NOT NULL | |
| `startedAt` | INTEGER NULL | |
| `finishedAt` | INTEGER NULL | |
| `exitCode` | INTEGER NULL | |
| `errorCode` | TEXT NULL | машиночитаемый код |
| `errorMessage` | TEXT NULL | |
| `logBytes` | INTEGER NOT NULL DEFAULT 0 | |
| `createdBy` | TEXT NOT NULL DEFAULT 'user' | `user` / `scheduler` |

Индексы: `(status, createdAt)`, `(serverId, createdAt DESC)`, `(serviceId, createdAt DESC)`, `(batchId)`.

### 6.7 `job_logs`

| Поле | Тип | Примечание |
|---|---|---|
| `jobId` | TEXT NOT NULL FK → jobs.id ON DELETE CASCADE | |
| `seq` | INTEGER NOT NULL | монотонно растёт в рамках задачи |
| `stream` | TEXT NOT NULL | `stdout` / `stderr` / `system` |
| `chunk` | TEXT NOT NULL | |
| `createdAt` | INTEGER NOT NULL | |

Составной PK: `(jobId, seq)`. Индекс `(jobId, seq)`.

### 6.8 `settings`

| Поле | Тип | Примечание |
|---|---|---|
| `key` | TEXT PK | |
| `value` | TEXT NOT NULL | JSON |
| `updatedAt` | INTEGER NOT NULL | |

Настройки по умолчанию:

```json
{
  "checkIntervalHours": 6,
  "globalConcurrency": 3,
  "scanRoots": ["/opt", "/srv", "/home"],
  "scanMaxDepth": 4,
  "jobLogRetentionDays": 30,
  "jobRetentionDays": 90,
  "checkRetentionDays": 90,
  "logMaxBytes": 10485760,
  "locale": "ru",
  "timezone": "UTC"
}
```

### 6.9 Retention

Ежедневно и при старте:

- `job_logs` старше 30 дней удаляются;
- `jobs` старше 90 дней удаляются;
- `service_checks` старше 90 дней удаляются.

Для задачи, чьи логи удалены, страница задания показывает «Логи истекли».

### 6.10 Удаление

- Удаление сервера каскадно удаляет его сервисы, проверки, пакеты, задачи и логи. UI предупреждает, что история будет потеряна.
- Сервис можно удалить, только если он не `enabled`; задачи сохраняются с `serviceId = NULL`.

## 7. Сканирование

Сканирование выполняется одной SSH-сессией. Все команды запускаются с `LC_ALL=C`, таймаутом и ограничением вывода.

### 7.1 Сбор сведений

1. **ОС** — чтение `/etc/os-release`.
2. **Окружение** — `command -v docker`, `docker --version`, `docker compose version`, `command -v systemctl`, `command -v apt-get`.
3. **Compose-проекты** — `docker compose ls --all --format json`. Для каждого проекта:
   - рабочая папка и файлы конфигурации из ответа;
   - `docker compose -f <files> --project-directory <workdir> config --format json` для образов и build-секций;
   - если команда не поддерживается, файлы читаются через SFTP и парсятся библиотекой `yaml`.
4. **Контейнеры** — `docker ps -a --format '{{json .}}'`. Контейнеры с меткой `com.docker.compose.project` не создают отдельную запись.
5. **systemd** — `systemctl list-units --type=service --state=running --no-legend --plain --no-pager`, затем для каждого юнита с непустым `WorkingDirectory` вызывается `systemctl show <unit> --property=...`. Юниты с рабочей папкой в `/usr`, `/lib`, `/etc` отбрасываются. Если `WorkingDirectory` находится внутри найденного git-репозитория, юнит не создаётся отдельным кандидатом, а становится restart-целью этого git-сервиса.
6. **Git-репозитории** — поиск `.git` (каталог или файл worktree/submodule) в настроенных корнях с ограничением глубины. Для каждого репозитория: корень, remote URL, текущая ветка, HEAD, наличие локальных изменений.
7. **apt** — наличие `apt-get`; список обновлений собирается отдельной задачей `apt_check`.

Общее время сканирования ограничено 120 секундами. Если часть шагов не удалась (например, нет Docker), сервер всё равно сохраняется, а в результате сканирования перечисляются недоступные проверки.

### 7.2 Обработка результатов

- Новые кандидаты создаются со `state = 'discovered'`.
- Существующие обновляют метаданные (путь, образы, рабочая папка, remote), но не перезаписывают пользовательские `name` и `config`.
- Пропавшие сервисы переводятся в `state = 'missing'`; записи и история сохраняются.
- Пользователь может включить кандидата (`enabled`), отключить (`disabled`) или игнорировать (`ignored`).
- Экран «Найдено» показывает тип, путь, предлагаемую стратегию и кнопки «Включить», «Игнорировать», «Настроить».

### 7.3 Автоопределение стратегии

Для git-репозитория предлагается:

| Признак | Build-команда | Restart |
|---|---|---|
| `package-lock.json` + build-скрипт | `npm ci && npm run build` | systemd-юнит или compose-проект, если найдены |
| `package.json` без lock + build-скрипт | `npm install && npm run build` | то же |
| `Makefile` с целью `build` | `make build` | то же |
| `go.mod` | `go build ./...` | то же |
| `pyproject.toml` | `python3 -m pip install -e .` | то же |
| `compose.yaml` / `docker-compose.yml` | `docker compose build` | `docker compose up -d` |
| ничего не найдено | пусто | пусто, применение заблокировано |

Если найдено несколько признаков, приоритет: compose → package.json → Makefile → go.mod → pyproject. Пользователь может изменить любую команду.

Для systemd-юнита без git-репозитория предлагается только мониторинг. Пользователь может задать `updateCommand`, и тогда обновление выполняется этой командой с последующим `systemctl restart`.

### 7.4 Дедупликация

Один и тот же объект не должен появляться дважды:

- Compose-проект владеет своей рабочей папкой. Если папка является git-репозиторием, отдельный git-сервис не создаётся.
- Если в Compose-проекте есть build-сервисы, обновление исходников входит в compose-стратегию: перед сборкой выполняется git pull.
- Если build-сервисов нет, изменения compose-файлов в git в MVP не отслеживаются: проект обновляется только через образы.
- Git-репозиторий, на который ссылается systemd-юнит, представлен одним git-сервисом с `restartKind = 'systemd'`; отдельный systemd-сервис не создаётся.
- systemd-юнит без git-репозитория — отдельный systemd-сервис (мониторинг или своя команда обновления).
- Контейнер с меткой `com.docker.compose.project` не создаётся как standalone.
- Дубликаты по полному пути исключаются; вложенные репозитории с разными путями показываются отдельно.

## 8. Стратегии обновления

### 8.1 Docker Compose

**Проверка:**

- собрать список образов проекта;
- определить архитектуру сервера (`docker info --format '{{.Architecture}}'`);
- для каждого образа сравнить локальный digest (`docker image inspect --format '{{json .RepoDigests}}'`) с удалённым (`docker manifest inspect --verbose <image>`); для multi-arch выбирается манифест под архитектуру сервера. Если платформа не найдена или registry недоступен — `unknown`, а не «обновлений нет»;
- для сервисов с `build:` проверить git-статус рабочей папки, если она является репозиторием;
- результат: список образов с флагами обновления.

**Применение:**

1. Если в проекте есть build-сервисы и рабочая папка — git-репозиторий:
   - проверить, что дерево не грязное (`GIT_DIRTY`);
   - выполнить `git pull --ff-only`; при расхождении — `GIT_DIVERGED` и остановка.
2. `docker compose -f <files> --project-directory <workdir> pull` — если есть образы.
3. `docker compose -f <files> --project-directory <workdir> build` — если есть build-сервисы.
4. `docker compose -f <files> --project-directory <workdir> up -d`.
5. `docker compose ps --format json` для фактического статуса.

Если git pull или сборка завершились ошибкой, `up -d` не выполняется. `--remove-orphans` не используется. Переменные окружения и `.env` проекта не меняются.

### 8.2 Git-репозиторий

**Проверка:**

- `git fetch --prune`;
- `git status --porcelain` — есть ли локальные изменения;
- `git rev-list --left-right --count HEAD...@{u}` — ahead/behind;
- `git log --format=... HEAD..@{u}` — список коммитов, не более 50 строк;
- если upstream не настроен или ветка detached — статус `unknown` с подсказкой.

**Применение:**

1. Проверить конфигурацию: `restartCommand` задан, иначе — `CONFIG_INVALID` до любых изменений.
2. Если рабочее дерево грязное — ошибка `GIT_DIRTY`, обновление не начинается.
3. `git pull --ff-only`. При расхождении веток — ошибка `GIT_DIVERGED`.
4. Если задана `buildCommand` — выполнить в каталоге репозитория через `bash -lc`. При ошибке — `BUILD_FAILED`, перезапуск не выполняется.
5. Выполнить `restartCommand`.
6. Проверить статус: `systemctl is-active <unit>` или `docker compose ps`, если задан соответствующий restart.

Важно: после успешного `git pull`, но неудачной сборки файлы на сервере уже обновлены, а сервис продолжает работать на старой версии. UI показывает предупреждение; автоматического отката нет.

### 8.3 systemd

**Проверка:**

- `systemctl show <unit> --property=ActiveState,SubState,ExecMainStartTimestamp`;
- если есть привязанный репозиторий — git-проверка;
- если задан `updateCommand` — статус `unknown` до применения (команда не выполняется на этапе проверки).

**Применение:**

- при наличии репозитория — git-стратегия, затем `systemctl restart <unit>`;
- иначе — `updateCommand`, затем `systemctl restart <unit>`;
- после — `systemctl is-active <unit>` и `systemctl status --no-pager -n 5`.

Для команд, требующих root, используется `sudo -n`; если sudo недоступен, задача падает с `SUDO_REQUIRED`.

### 8.4 APT

**Проверка:**

1. `sudo -n true` — иначе `SUDO_REQUIRED`.
2. `sudo -n env LC_ALL=C apt-get update`.
3. `sudo -n env LC_ALL=C apt-get -s upgrade` — парсинг строк `Inst`.
4. Признак security — источник содержит `-security`.
5. `test -f /var/run/reboot-required` — флаг перезагрузки.

Результат сохраняется в `package_updates` и `servers.rebootRequired`.

**Применение:**

```
sudo -n env DEBIAN_FRONTEND=noninteractive LC_ALL=C apt-get -y \
  -o Dpkg::Options::=--force-confdef \
  -o Dpkg::Options::=--force-confold \
  upgrade
```

- без `dist-upgrade`, `autoremove` и автоматической перезагрузки;
- конфликты конфигурационных файлов разрешаются сохранением текущих (`--force-confold`);
- при блокировке apt — ошибка `APT_LOCKED`;
- после — повторная проверка и обновление флага reboot-required.

### 8.5 Standalone-контейнеры

Только мониторинг:

- `docker image inspect` локального образа;
- `docker manifest inspect` удалённого;
- отображение статуса контейнера и доступного обновления;
- кнопка обновления заблокирована с пояснением: «Переведите контейнер на Compose или обновите вручную».

### 8.6 Таймауты и логи

| Операция | Таймаут |
|---|---|
| scan | 120 с |
| check | 300 с |
| apply | 1800 с |
| apt | 3600 с |

- Лог ограничен 10 МБ; после лимита запись прекращается, в конце добавляется строка `[log truncated]`.
- Каждая команда логируется с префиксом `$` (кроме потенциально секретных значений — их не логируем).
- stderr пишется в тот же поток с пометкой.

## 9. Интерфейс

### 9.1 Каркас

- Боковое меню: «Обзор», «Серверы», «Задания», «Настройки».
- Шапка: переключатель RU/EN, тема, выход.
- Тёмная/светлая тема по системной настройке.
- Десктоп-ориентированный интерфейс; планшет поддерживается, мобильный — не приоритет.

### 9.2 Маршруты

| Маршрут | Назначение |
|---|---|
| `/login` | Вход |
| `/` | Обзор |
| `/servers` | Список серверов |
| `/servers/[id]` | Сервер: сервисы, пакеты, найденное, история, настройки |
| `/services/[id]` | Карточка сервиса и стратегия |
| `/jobs` | Список заданий |
| `/jobs/[id]` | Задание и живой лог |
| `/settings` | Глобальные настройки |

### 9.3 Обзор

- Карточки: серверы онлайн/офлайн, сервисы с обновлениями, активные задачи, последняя проверка.
- Таблица серверов: имя, статус, ОС, число сервисов, число обновлений, последняя связь, быстрые кнопки «Сканировать» и «Проверить».
- Лента последних задач.
- Кнопка «Проверить все серверы».

### 9.4 Серверы

- Поиск, фильтр по тегам.
- Добавление: имя, host, port, пользователь, ключ (выбор из файлов `KEYS_DIR`), теги.
- При сохранении: подключение, показ fingerprint, подтверждение. Сервер сохраняется только после подтверждения; до этого форма остаётся открытой.
- При изменении host или port fingerprint проверяется заново; без подтверждения новое подключение не используется в задачах.

### 9.5 Сервер

- Шапка: статус, ОС, Docker/Compose, последняя связь, кнопки «Сканировать», «Проверить всё».
- Вкладка «Сервисы»: таблица с именем, типом, текущей и доступной версией, статусом, последней проверкой, действиями. Мультивыбор, массовые «Проверить» и «Обновить».
- Вкладка «Пакеты»: список пакетов, текущая/новая версия, security-флаг, кнопки «Проверить» и «Обновить пакеты», баннер reboot required.
- Вкладка «Найдено»: кандидаты, предложенная стратегия, кнопки «Включить», «Игнорировать», «Настроить».
- Вкладка «История»: задания сервера.
- Вкладка «Настройки»: параметры подключения, теги, fingerprint, удаление.

### 9.6 Сервис

- Карточка: тип, сервер, путь, текущая/доступная версия, статус, последняя проверка.
- Редактор стратегии по типу.
- Детали обновления: коммиты, образы, digest.
- Кнопки «Проверить» и «Обновить».
- История проверок и заданий.
- Состояния: включить, отключить, игнорировать, удалить.

### 9.7 Задания

- Список с фильтрами по статусу, серверу, типу; пагинация.
- Страница задания: статус, длительность, ошибка, живой лог, скачивание, повтор.
- Лог: SSE, восстановление по `Last-Event-ID`, автопрокрутка с отключением, ANSI-цвета.
- SSE-маршрут работает в Node.js runtime; ответ содержит `X-Accel-Buffering: no`, reverse proxy не должен буферизовать поток.

### 9.8 Подтверждение обновления

Модалка показывает:

- сервис/сервер и тип обновления;
- точные команды, которые будут выполнены;
- предупреждение «Автоматического отката нет»;
- кнопку подтверждения.

Для массового обновления показывается список сервисов и предупреждение, что задачи будут выполняться последовательно по каждому серверу.

### 9.9 Статусы и локализация

- Сервер: `online`, `offline`, `unknown`.
- Состояние сервиса: `discovered`, `enabled`, `disabled`, `ignored`, `missing`.
- Статус сервиса: `ok`, `update_available`, `unknown`, `error`.
- Задача: `queued`, `running`, `succeeded`, `failed`, `interrupted`, `cancelled`.
- Все подписи, ошибки и подсказки — в `ru.json` и `en.json`; язык в cookie, по умолчанию `ru`.
- Сырые логи не переводятся.

## 10. Безопасность

- **Аутентификация:** один администратор, пароль из `ADMIN_PASSWORD` (минимум 12 символов). Сравнение — constant-time по SHA-256 дайджестам.
- **Сессия:** JWT (HS256, `jose`) в cookie `updater_session`, HttpOnly, SameSite=Lax, Secure по флагу `COOKIE_SECURE`, срок 7 дней.
- **Rate limit:** 5 попыток входа за 15 минут на IP, в памяти процесса.
- **CSRF:** SameSite=Lax + проверка Origin для всех мутирующих запросов; server actions используют встроенную защиту Next.js.
- **Доступ:** все страницы и API требуют сессии, кроме `/login`, `POST /api/auth/login` и `GET /api/health`; health отдаёт только статус и не содержит данных.
- **SSH-ключи:** только файлы в `KEYS_DIR`, монтируется read-only; в БД — имя файла. Проверка, что итоговый путь находится внутри `KEYS_DIR`; проверка прав 0600. Ключи с парольной фразой не поддерживаются.
- **Host key:** TOFU. Первое подключение возвращает fingerprint, пользователь подтверждает; при несовпадении — блокировка и запись в лог. Автоматического принятия нет.
- **Команды:** идентификаторы и пути экранируются; произвольные команды — доверенный ввод администратора, UI предупреждает об ответственности.
- **Заголовки:** CSP, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
- **Секреты:** не логируются; БД и бэкапы с правами 0600.
- **Сеть:** приложение рассчитано на LAN/VPN за TLS-прокси; публичное выставление не рекомендуется.
- **Аудит:** все действия фиксируются в `jobs`; входы и ошибки — в логах приложения.

## 11. Конфигурация и деплой

### 11.1 Переменные окружения

| Переменная | Обязательна | По умолчанию | Назначение |
|---|---|---|---|
| `ADMIN_PASSWORD` | да | — | пароль администратора, ≥12 символов |
| `SESSION_SECRET` | да | — | секрет подписи JWT, ≥32 символов |
| `DATABASE_PATH` | нет | `/app/data/updater.db` | путь к SQLite |
| `KEYS_DIR` | нет | `/app/keys` | каталог SSH-ключей |
| `TZ` | нет | `UTC` | таймзона планировщика |
| `COOKIE_SECURE` | нет | `true` | Secure-флаг cookie |
| `PORT` | нет | `3000` | порт приложения |
| `LOG_LEVEL` | нет | `info` | уровень логов pino |

При отсутствии обязательных переменных приложение завершается с понятной ошибкой.

`COOKIE_SECURE=true` требует HTTPS на стороне браузера. Если дашборд открывается по HTTP в доверенной LAN (например, напрямую `http://192.168.1.110:3000`), переменную нужно явно установить в `false`; рекомендуется вместо этого поставить reverse proxy с TLS.

### 11.2 Docker

- Multi-stage Dockerfile: `node:22-bookworm-slim`, установка зависимостей, сборка Next.js (`output: "standalone"`), runtime-стадия.
- Не-root пользователь.
- Тома: `./data:/app/data`, `./keys:/app/keys:ro`.
- Healthcheck: `GET /api/health` → `{ "status": "ok" }` при доступной БД.
- Порт 3000; TLS завершается внешним reverse proxy.

Пример `docker-compose.yml`:

```yaml
services:
  updater:
    build: .
    restart: unless-stopped
    ports:
      - "${BIND_ADDR:-127.0.0.1}:3000:3000"
    environment:
      ADMIN_PASSWORD: ${ADMIN_PASSWORD}
      SESSION_SECRET: ${SESSION_SECRET}
      COOKIE_SECURE: "true"
      TZ: Europe/Moscow
    volumes:
      - ./data:/app/data
      - ./keys:/app/keys:ro
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 20s
```

`BIND_ADDR` по умолчанию `127.0.0.1` — приложение доступно только через reverse proxy на том же хосте. Для прямого доступа по LAN задаётся `BIND_ADDR=0.0.0.0`, и тогда обязателен `COOKIE_SECURE=false` либо TLS-прокси.

### 11.3 Эксплуатация

- Миграции применяются при старте; приложение — единственный экземпляр.
- Обновление приложения: сборка нового образа, `docker compose up -d`; активные задачи получают `interrupted`.
- Бэкап: на хосте `sqlite3 ./data/updater.db ".backup './backup/updater.db'"`; рекомендуется ежедневный cron.
- Восстановление: остановить контейнер, заменить файл БД, запустить.
- README содержит инструкции по reverse proxy (Caddy), бэкапу и добавлению ключей.

### 11.4 Целевой хост

- Дашборд разворачивается на выделенном сервере `192.168.1.110` в локальной сети.
- Этот хост — единственная центральная точка управления; агенты на управляемые серверы не ставятся.
- Предусловия: установлены Docker Engine и Compose v2; есть сетевой доступ по SSH к управляемым серверам; порт приложения доступен администратору (напрямую или через reverse proxy).
- Рекомендуемая схема: Caddy/Traefik на этом же хосте завершает TLS и проксирует на `127.0.0.1:3000`. Если TLS не используется, дашборд слушает только LAN и `COOKIE_SECURE=false`.
- SSH-ключи для управляемых серверов размещаются в `./keys` на этом хосте и монтируются в контейнер read-only.

## 12. Тестирование

### 12.1 Unit (Vitest)

- парсеры: `/etc/os-release`, `docker compose ls`, `docker compose config`, `docker ps`, `systemctl show`, `git status/rev-list/log`, `apt-get -s upgrade`;
- построение и экранирование команд, защита от path traversal;
- стратегии с fake-executor: успешные сценарии и ошибки `GIT_DIRTY`, `GIT_DIVERGED`, `BUILD_FAILED`, `SUDO_REQUIRED`, `APT_LOCKED`, `COMMAND_TIMEOUT`;
- auth: проверка пароля, JWT, rate limit, Origin;
- настройки и retention;
- полнота словарей `ru.json` / `en.json`.

### 12.2 Integration

- временная SQLite и репозитории;
- очередь: захват задач, лимиты, сериализация по серверу, восстановление `running` → `interrupted`;
- SSE: backlog + live-чанки, `Last-Event-ID`;
- тестовый SSH-сервер на `ssh2`, эмулирующий команды и stderr;
- проверка host key: совпадение и несовпадение.

### 12.3 E2E (Playwright)

- вход и выход, rate limit;
- добавление сервера с mock SSH, подтверждение fingerprint;
- сканирование → включение сервиса → проверка → применение;
- массовые действия;
- просмотр живого лога;
- переключение RU/EN.

### 12.4 CI

- `tsc --noEmit`, ESLint, Prettier;
- Vitest;
- сборка Docker-образа;
- e2e — по возможности, с mock SSH.

## 13. Этапы реализации

1. **Каркас**
   - Next.js + TypeScript + Tailwind + shadcn/ui.
   - Drizzle + SQLite + миграции.
   - Auth, layout, i18n, Docker, healthcheck.
   - Критерий: приложение собирается и запускается, вход работает.

2. **Серверы и SSH**
   - CRUD серверов, выбор ключа, fingerprint TOFU.
   - Очередь задач и воркер.
   - Сканирование и экран «Найдено».
   - Критерий: сервер добавляется, сканируется, кандидаты появляются.

3. **Проверки**
   - Compose digests, git behind, container digests, apt, systemd.
   - Планировщик, обзор, история проверок.
   - Критерий: статусы обновлений корректны, проверка идёт по расписанию.

4. **Применение**
   - Compose, git, apt; подтверждение, SSE-логи, история, массовые действия, статус после.
   - Критерий: обновления применяются, логи живые, история сохраняется.

5. **Доводка**
   - Retention, бэкапы, e2e, security headers, документация.
   - Критерий: критерии приёмки MVP выполнены.

## 14. Критерии приёмки MVP

- Добавляются и сканируются 20 серверов; найденные сервисы включаются и настраиваются.
- Проверка корректно показывает обновления для Compose, git, apt и standalone-контейнеров.
- Выборочное и массовое применение работает; логи идут в реальном времени; история сохраняется.
- SSH-ключи не попадают в БД; вход обязателен; fingerprint проверяется; при несовпадении подключение блокируется.
- Незавершённые задачи после рестарта помечаются `interrupted` и не повторяются автоматически.
- Интерфейс полностью доступен на русском и английском.
- Развёртывание выполняется одним `docker-compose.yml`; healthcheck проходит.
- Unit- и integration-тесты зелёные; Docker-образ собирается.

## 15. Допущения и риски

- **Допущение:** на серверах Debian/Ubuntu, Docker Engine и Compose v2, systemd.
- **Допущение:** SSH-пользователь — root или имеет NOPASSWD sudo для apt и systemctl.
- **Допущение:** доступ к приватным registry настроен на самих серверах.
- **Допущение:** дашборд разворачивается на `192.168.1.110`; на хосте установлены Docker Engine и Compose v2.
- **Допущение:** приложение имеет сетевой доступ к серверам по SSH.
- **Риск:** хост дашборда — единая точка отказа; нужны бэкапы SQLite и каталога ключей.
- **Риск:** `docker manifest inspect` может не работать с приватным registry или без сети — статус будет `unknown`, а не «обновлений нет».
- **Риск:** `docker compose config --format json` требует современной версии Compose; есть fallback на чтение YAML через SFTP.
- **Риск:** apt upgrade необратим; защита — только явное подтверждение и отсутствие автоматического применения.
- **Риск:** после `git pull` и неудачной сборки файлы обновлены, сервис не перезапущен; автоматического отката нет.
- **Риск:** изменения compose-файлов в git не отслеживаются, если у проекта нет build-сервисов.
- **Риск:** сканирование больших git-репозиториев может быть медленным; глубина и таймаут ограничены.
- **Риск:** SQLite и in-process планировщик требуют единственного экземпляра приложения.
- **Риск:** systemd-юниты могут быть видны не полностью при ограниченных правах пользователя.

## 16. Журнал решений

| Решение | Выбор |
|---|---|
| Стек | TypeScript + Next.js + SQLite |
| Архитектура | Один процесс, встроенный воркер |
| Доступ к серверам | Центральный, без агентов, по SSH |
| Регистрация | Серверы вручную, сервисы сканированием |
| Процедуры обновления | Автоопределение + правка в UI |
| Применение | Сначала проверка, потом ручное применение |
| Откат | Нет в MVP |
| Standalone-контейнеры | Только мониторинг в MVP |
| Пакеты | Только Debian/Ubuntu, apt |
| Авторизация | Один администратор, пароль |
| SSH-ключи | Файлы в примонтированном каталоге |
| Интерфейс | RU/EN, по умолчанию RU |
| Деплой | Docker Compose, один экземпляр |
| Хост дашборда | 192.168.1.110 |
