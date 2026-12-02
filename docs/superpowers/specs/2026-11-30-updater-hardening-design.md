# Updater — уточнение архитектуры, надёжности и UX

**Дата:** 2026-11-30  
**Статус:** утверждена пользователем 2026-11-30  
**Базовые документы:**
- `docs/superpowers/specs/2026-11-28-updater-dashboard-design.md` («базовая спецификация»);
- `docs/superpowers/plans/2026-11-28-updater-dashboard.md` («базовый план»).

## 1. Назначение документа

Документ фиксирует одобренные уточнения базовой спецификации до начала реализации. Он не меняет стек, архитектуру одного Node.js-процесса, agentless SSH-подход или границы MVP.

При расхождении с базовой спецификацией и базовым планом после утверждения настоящего документа приоритет имеют решения из этого документа. После ревью соответствующие изменения должны быть внесены в основной implementation plan; поддерживать две независимые версии плана не требуется.

## 2. Неизменные ограничения

- Next.js App Router, React, TypeScript strict, Tailwind CSS, shadcn/ui и TanStack Table сохраняются.
- Приложение работает в одном экземпляре и одном Node.js-процессе; worker, scheduler, SQLite и SSE остаются встроенными.
- SQLite используется через better-sqlite3 и Drizzle в WAL; внешняя очередь, distributed locks и connection pooling не добавляются.
- Автоматическое применение и автоматический rollback не добавляются.
- Standalone-контейнеры остаются read-only.
- Уведомления, multiuser, health-check с rollback и обновление дашборда из UI остаются post-MVP.
- Все background-операции по-прежнему представлены записями `jobs`; применение требует явного подтверждения администратора.

## 3. Доменные инварианты

1. Ошибка или неполнота discovery не означает отсутствие удалённого объекта.
2. Подтверждённый preview и исполняемый command plan должны совпадать.
3. На одном сервере одновременно выполняется не более одной задачи.
4. Терминальный статус задачи не может быть перезаписан более поздним завершением worker.
5. Запущенный apply нельзя отменить; queued apply можно отменить атомарно.
6. После обрыва SSH во время apply автоматическое повторное выполнение запрещено.
7. `unknown` никогда не отображается как «обновлений нет».
8. Успешная повторная проверка после частичного apply не означает успешное обновление работающего сервиса.
9. Host key mismatch блокирует аутентификацию и все удалённые команды; bypass не предоставляется.
10. Массовая операция сообщает результат по каждому элементу, включая пропущенные и неподдерживаемые.

## 4. Модель данных

Базовые таблицы сохраняются. Дополнения должны быть оформлены обычными Drizzle-миграциями.

### 4.1 `servers`

В базовую схему включаются поля, уже предусмотренные базовым планом:

- `lastCheckAt INTEGER NULL` — завершение последней попытки server-wide check, включая неуспешную;
- `lastAptCheckAt INTEGER NULL` — завершение последней попытки apt check, включая неуспешную.

Добавляется:

- `lastSuccessfulCheckAt INTEGER NULL` — последняя успешно завершённая полная проверка сервисов.

Семантика существующих полей:

- `packagesCheckedAt` — время последнего успешного снимка `package_updates`;
- `lastAptCheckAt` — время последней попытки apt check, включая ошибку;
- UI различает «последняя попытка» и «последняя успешная проверка»;
- scheduler использует timestamps попыток, а представления свежести данных — timestamps успеха и соответствующие `lastError`.

Правила retry неуспешной scheduled check задаются в разделе 7; повторный tick каждую минуту запрещён.

### 4.2 `services`

Добавляется:

- `previousState TEXT NULL` — состояние `discovered/enabled/disabled` до первого перехода в `missing`.

Инварианты:

- при первом переходе в `missing` сохраняется прежнее состояние;
- повторный scan не перезаписывает `previousState`, пока сервис остаётся `missing`;
- при повторном обнаружении восстанавливается `previousState`, после чего поле очищается;
- `ignored` не переводится в `missing`;
- отсутствие сервиса фиксируется только для авторитетно завершённой области discovery.

Владение данными:

- discovery может обновлять `path` и технические discovery-метаданные;
- пользовательские `name`, `state` и изменённый `config` не перезаписываются;
- для `discovered` предложенный config можно обновлять;
- для `enabled/disabled/ignored` пользовательский config сохраняется; динамические сведения получаются при check и не требуют перезаписи config.

### 4.3 `jobs`

Добавляются:

- `cancelRequestedAt INTEGER NULL` — запрос отмены running read-only задачи;
- `payload TEXT NULL` — JSON со снимком входных данных и command plan;
- `result TEXT NULL` — JSON со структурированным итогом выполнения.

`payload` для apply содержит как минимум:

- `serviceUpdatedAt` — версию подтверждённой конфигурации;
- снимок service config, необходимый для проверки соответствия;
- точный command plan;
- `commandPlanHash` — SHA-256 от канонического JSON command plan для диагностики расхождений.

`result` может содержать:

- фазу завершения;
- `remoteChange: "none" | "possible" | "confirmed"`;
- количество успешных, failed и skipped элементов;
- per-item результаты server-wide check;
- предупреждения discovery и сведения о неполном покрытии;
- факт выполнения повторной проверки и её ошибку.

Произвольные команды и логи считаются чувствительными: payload, result и download доступны только аутентифицированному администратору.

### 4.4 История и retention

- `service_checks`, `package_updates`, `job_logs` и настройки retention сохраняют базовую модель.
- Retention выполняется ограниченными партиями и не затрагивает активные задачи и их логи.
- Один массовый DELETE по всей истории в одной долгой транзакции запрещён.
- Отсутствие строк лога при `logBytes > 0` по-прежнему отображается как «Логи истекли».

## 5. Жизненный цикл задач и очередь

### 5.1 Атомарность

Переходы задач централизуются в domain/repository слое. Допустимые переходы проверяются как в TypeScript, так и условиями SQL UPDATE.

- Claim выполняет только `queued → running` в короткой транзакции.
- `activeServers` в памяти является оптимизацией; проверка активных задач в БД остаётся обязательной.
- Завершение допускается только из ожидаемого `running`; terminal состояние не перезаписывается.
- Enqueue и проверка дубликатов выполняются в одной короткой транзакции.
- Глобальный лимит параллелизма и лимит одного running на сервер действуют независимо от способа создания задачи: UI, bulk, retry или scheduler.

### 5.2 Дедупликация

Политика учитывает не только активную задачу того же `serviceId`, но и конфликтующие server-wide операции:

- повторный identical check не ставится в очередь;
- ручной check, check-all и scheduler не создают эквивалентные активные задачи;
- apply остаётся сериализованным со всеми остальными задачами сервера;
- конфликт возвращается как понятный 409 или как per-item `skipped` в bulk, а не молча игнорируется.

### 5.3 Отмена

- Queued `scan/check/apt_check/apply/apt_apply` может быть переведён в `cancelled`, если атомарный UPDATE подтвердил, что задача ещё queued.
- Running `scan/check/apt_check` получает `cancelRequestedAt` и `AbortSignal`; окончательный `cancelled` устанавливает worker после остановки executor.
- Running `apply/apt_apply` возвращает `JOB_NOT_CANCELLABLE`.
- Гонки cancel-vs-claim и finish-vs-cancel не должны приводить к `succeeded` после подтверждённой отмены.

### 5.4 Retry и восстановление

- После рестарта `running → interrupted`; автоматический повтор запрещён.
- Retry создаёт новый job и сохраняет старый неизменным.
- Retry read-only задачи разрешён из terminal состояния при отсутствии конфликтующей активной задачи.
- Retry apply после `failed/interrupted/cancelled` требует нового check/preview и явного подтверждения. Произвольные build/update/restart команды не считаются идемпотентными.
- Автоматический retry apply после SSH disconnect запрещён.

## 6. Preview и применение

### 6.1 Единый command plan

`UpdateStrategy.preview` и `UpdateStrategy.apply` используют один чистый builder команд. Plan включает:

- preflight-проверки;
- условия остановки;
- мутирующие команды;
- post-check;
- понятную фазу для UI и логов.

Preview разделяет проверки и команды, изменяющие сервер. При изменении structured-полей restart редактор заново генерирует команду и показывает изменение.

### 6.2 Защита от stale preview

При enqueue сохраняются command plan и `service.updatedAt`. Worker перед первой удалённой командой повторно проверяет:

- существование и `enabled` состояние сервиса;
- соответствие `updatedAt` и config подтверждённому снимку;
- отсутствие конфликтующей активной задачи;
- подтверждённый fingerprint.

При расхождении apply завершается машиночитаемой ошибкой `PREVIEW_STALE` без удалённых мутирующих команд. Пользователь должен получить новый preview.

### 6.3 Частичное изменение удалённого состояния

`ApplyResult` дополняется фазой и `remoteChange`.

- До первой мутирующей команды — `none`.
- После подтверждённого `git pull`, package operation или другого изменения — `confirmed`.
- После обрыва связи, когда выполнение команды неизвестно, — `possible`.

После `possible/confirmed` worker выполняет best-effort read-only recheck, если это безопасно. Ошибка recheck не заменяет основной результат apply.

Пример обязательного UI-результата: при successful `git pull` и failed build отображается «исходники обновлены; сборка/перезапуск не завершены». Git check может показывать синхронизацию репозитория, но не отменяет предупреждение последнего apply.

### 6.4 Server-wide check

Если ошибки отдельных сервисов не делают весь job failed, job обязан содержать structured summary с per-item результатами. UI показывает частичный итог, а не безусловный зелёный успех.

Разбиение server-wide check на отдельные jobs не выполняется заранее. Оно допускается как последующая оптимизация только при подтверждённом приближении к общему timeout 300 секунд.

## 7. Scheduler

- Scheduler по-прежнему создаёт только `check` и `apt_check`.
- Due-расчёт использует timestamps попыток и пропускает активные эквивалентные задачи.
- После успеха применяется обычный интервал и детерминированное распределение нагрузки.
- После ошибки следующая scheduled-попытка того же типа допускается через 15 минут; после успеха применяется обычный интервал 6 часов. Ручная попытка обновляет соответствующий timestamp попытки и поэтому также отодвигает следующий scheduled запуск.
- Интервал 15 минут покрывается fake-timer тестами; автоматическое применение обновлений остаётся запрещённым.
- UI не называет failed attempt успешной проверкой.

## 8. Discovery

### 8.1 Результат сканера

Каждый сканер возвращает кандидатов, warnings и покрытие `complete/partial/failed`.

- `complete` разрешает отмечать отсутствующие объекты только в успешно покрытой области.
- `partial/failed` запрещает mark-missing для затронутого типа или root.
- Пустой успешный результат отличается от ошибки команды и ошибки парсера.
- Покрытие и warnings сохраняются в результате scan job и доступны UI.

### 8.2 Дедупликация

Базовые правила Compose/Git/systemd/container сохраняются. Дополнительно тестами фиксируются:

- repo root совпадает с Compose workdir;
- Compose workdir вложен в monorepo;
- несколько Compose-проектов в одном repo;
- `.git` как файл;
- повторяющиеся и нормализованные пути.

Нельзя удалять самостоятельный git-candidate только на основании неформального совпадения префикса пути.

### 8.3 Compose и systemd

- Compose-команды единообразно включают `-p <projectName>`, `-f ...` и `--project-directory ...` там, где это требуется для однозначного выбора проекта.
- Связанный с git systemd-юнит представляется одним git-service согласно базовой дедупликации.
- Systemd-service без repo выполняет `updateCommand`, затем restart и post-check.
- Не допускается двойной restart через одновременное применение git restart config и systemd restart.
- SFTP/YAML fallback, который не может корректно учесть interpolation, `env_file`, `extends` или merge нескольких Compose-файлов, возвращает partial/unknown, а не пустой набор образов.

### 8.4 Docker digest

Проверка обновлений сравнивает только однотипные digest.

До завершения реализации Compose/container check необходимо добавить реальные fixtures для:

- manifest index и platform-specific manifest;
- одинакового digest — результат `ok`;
- различного digest — `update_available`;
- недоступного registry, pinned digest, отсутствующего локального image и неизвестной архитектуры — `unknown` либо документированный частный случай.

Если локальный `RepoDigests` и выбранный удалённый platform digest несопоставимы, сравнение запрещено. Нельзя превращать неопределённость в обновление или его отсутствие.

## 9. SSH и TOFU

### 9.1 Первичный probe

Первичный probe получает host key на handshake и завершается до publickey authentication. До подтверждения fingerprint:

- private key не используется для аутентификации на недоверенном хосте;
- удалённые команды не выполняются;
- fingerprint не сохраняется в БД.

После явного подтверждения приложение заново подключается с ожидаемым fingerprint, проверяет SSH authentication и только затем сохраняет сервер/fingerprint. Если host key изменился между probe и confirm, сохранение запрещено.

### 9.2 Mismatch и ротация

- `HOST_KEY_MISMATCH` не представляется как обычный offline.
- Сохранённый fingerprint не меняется автоматически.
- Ротация требует нового probe и повторного явного подтверждения.
- До завершения ротации jobs используют старое доверенное значение и блокируются при mismatch.
- UI может показать старый и новый fingerprint, но не предоставляет «пропустить один раз».

### 9.3 Соединения и обрывы

- Используется соединение на job с bounded keepalive, connect timeout, exec timeout и общим timeout задачи.
- Автоматический reconnect/re-exec для apply запрещён.
- Для read-only допустим один reconnect только до отправки команды.
- `close/error/timeout/abort` завершают операцию ровно один раз.
- stdout/stderr и SFTP ограничены по байтам; обрыв не отключает лимиты.

## 10. SQLite и логи

- Транзакции не охватывают SSH, SSE, timers или другое ожидание.
- `foreign_keys=ON`, WAL и `busy_timeout` проверяются integration-тестами.
- Миграции завершаются до запуска worker/scheduler.
- Логи буферизуются небольшими партиями по размеру/времени и записываются короткими транзакциями.
- `seq` выделяется атомарно; flush при terminal выполняется ровно один раз.
- Лимит лога вычисляется в UTF-8 bytes; truncation marker обязателен.
- Авария может потерять только последний небольшой незаписанный буфер; это не должно менять корректность terminal state.
- БД, WAL и backups должны иметь ограничительные права; процесс использует безопасный `umask`.

Backup остаётся операционной процедурой через SQLite `.backup`. Runbook должен включать restore drill, `integrity_check`, контролируемое обращение с `-wal/-shm`, миграции и healthcheck. UI для backup не добавляется.

## 11. SSE

Для каждого подключения порядок следующий:

1. Подписаться на live и начать буферизацию.
2. Прочитать backlog после валидированного `Last-Event-ID`/`after`.
3. Отдать backlog.
4. Отдать live-записи с большими seq, отсортировав и дедуплицировав.
5. Перепроверить terminal status, чтобы закрыть end-race.

Требования:

- event ID соответствует `job_logs.seq`;
- heartbeat не меняет seq;
- очередь каждого subscriber ограничена;
- при переполнении медленный поток закрывается, а клиент восстанавливается из SQLite по последнему ID;
- `request.signal` отменяет subscription и heartbeat;
- browser EventSource показывает `live/reconnecting/finished/offline`;
- существующий текст лога не очищается при reconnect;
- ANSI HTML экранируется, копирование возвращает plain text.

## 12. GUI

### 12.1 Информационная архитектура

Добавляется глобальный маршрут `/services` и пункт Sidebar между «Серверы» и «Задания».

- Глобальный список показывает сервисы всех серверов и отвечает на вопрос «что можно обновить».
- Используются существующие service domain/repository и повторно используемый `ServiceTable`; для server-rendered фильтрации отдельный новый client API не обязателен.
- Breadcrumbs: `Серверы → {server} → {service}` и `Задания → {batch/job}`.
- Вкладка, filters, sort, page и выбранный сервер/tag хранятся в URL `searchParams`.
- Back/Forward восстанавливают контекст.

### 12.2 Таблицы

- Servers (~20 записей) могут использовать client-side поиск и tags.
- Services и jobs используют server-side filtering/sorting/pagination по 50–100 строк.
- Виртуализация таблиц без измеренной необходимости не добавляется.
- Порядок сортировки стабилен благодаря уникальному tie-breaker.
- Выделение bulk ограничено 100 ID; UI явно сообщает, входят ли строки других страниц.
- Disabled row action содержит причину.

Для каждой таблицы определяются состояния:

- initial loading;
- background refresh с сохранением данных;
- пустой реестр;
- пустой результат фильтра;
- успешная проверка без обновлений;
- unknown/stale;
- error с сохранением последних данных и retry.

### 12.3 Apply dialog и bulk

Dialog показывает:

- сервер/сервис/тип;
- время последней успешной проверки;
- preflight и мутирующие команды;
- риски dirty/diverged/no rollback;
- eligible/ineligible элементы bulk;
- безопасную первичную фокусировку и закрытие до enqueue.

После enqueue сообщение означает только «поставлено в очередь» и содержит ссылку на job/batch. Queued apply можно отменить; running apply нельзя.

Batch view на `/jobs?batchId=...` показывает counts и per-item состояния. API различает created, skipped, unsupported и failed; сумма результатов соответствует исходному количеству элементов.

### 12.4 JobLogViewer

- Autoscroll приостанавливается при ручной прокрутке вверх.
- Доступны счётчик новых строк и возврат к tail.
- Поддерживаются поиск по загруженному тексту и фильтр stdout/stderr/system.
- Большой лог открывается с tail; число отображаемых строк ограничено, полный download сохраняется.
- Поток логов не использует навязчивый `aria-live`; смена состояния подключения объявляется отдельно.

### 12.5 TOFU UI

- Полный SHA256 fingerprint отображается моноширинным шрифтом и копируется.
- Подтверждение требует явного checkbox о внешней сверке.
- Keyboard navigation не позволяет обойти подтверждение.
- Mismatch имеет отдельный блокирующий баннер и flow ротации.

### 12.6 Долгие операции

- UI различает queued/running/finished и elapsed.
- Можно показывать фактическую фазу command plan, но не выдуманный процент.
- Активный job доступен из строки сервера/сервиса.
- Повторный клик не создаёт дубликат.
- Ошибка фонового обновления не очищает последние данные.

### 12.7 Локализация, доступность и окна

- RU/EN сохраняются для всех новых строк и ошибок.
- Plural forms используют `Intl.PluralRules`; даты — `Intl.DateTimeFormat` с locale/timezone.
- Статусы имеют текст/иконку, а не только цвет.
- Диалоги, таблицы и TOFU доступны с клавиатуры; focus видим и возвращается после dialog.
- Цель визуальной проверки — WCAG AA для текста и controls.
- Проверяются 1280×720, 768×1024, zoom 200%, light/dark и RU/EN.
- Горизонтальный scroll допускается внутри таблицы, но не всей страницы.

## 13. Безопасность API и приложения

- Общий Route Handler wrapper применяет session, Origin, zod params/query/body и единый error mapping.
- Все mutations проходят Origin check; сравнение учитывает scheme и host.
- Forwarded headers доверяются только при явно настроенном trusted proxy; spoofed `X-Forwarded-For` не должен обходить login limiter.
- In-memory rate-limit buckets имеют ограниченный lifetime/размер.
- Probe/check-all/bulk дополнительно ограничиваются по частоте; сохраняются dedup, global concurrency и bulk limit 100.
- JWT verification явно ограничивает HS256, проверяет expiration и использует issuer/audience.
- Cookie flags из базовой спецификации сохраняются.
- pino не получает request bodies, env, private keys, cookies или Authorization; известные секреты проходят redaction.
- SSH output считается потенциально чувствительным, поскольку гарантированная очистка произвольного вывода невозможна.
- CSP разрешает same-origin SSE без ослабления остальных ограничений.

## 14. Тестирование

### 14.1 Unit

В первую очередь:

- shell quoting и safe absolute paths;
- job transitions и cancellation policy;
- parsers и реальные Docker fixtures;
- scanner coverage, dedup и previousState;
- общий command builder и preview/apply equivalence;
- UTF-8 log truncation;
- auth, Origin, trusted proxy и rate limit;
- RU/EN dictionaries и plural forms.

### 14.2 Integration

- claim/cancel/finish/retry races;
- глобальный и per-server parallelism;
- recovery `running → interrupted`;
- enqueue dedup и bulk conflicts;
- selective mark-missing и восстановление state;
- preview snapshot и `PREVIEW_STALE` без exec;
- retention партиями;
- SSE backlog/live race, end-race, slow consumer и cleanup;
- backup restore и `integrity_check`.

### 14.3 Mock SSH

- probe без publickey auth;
- mismatch без auth/exec;
- смена ключа между probe и confirm;
- timeout и output limit;
- disconnect на каждой фазе apply;
- отсутствие автоматического re-exec;
- stderr и ANSI/plain log behavior.

### 14.4 Playwright

Минимальные сквозные сценарии:

1. Login/rate limit.
2. Add server → fingerprint → scan → enable.
3. Check → preview → apply → live log → reconnect.
4. Successful pull + failed build с сохраняющимся предупреждением.
5. Bulk с успехом, ошибкой, unsupported и skipped.
6. Queued apply cancellation.
7. Host key mismatch и явная ротация.
8. Глобальный `/services`, URL filters и возврат из job.
9. Keyboard-only, RU/EN, light/dark и поддерживаемые размеры окна.

## 15. Порядок реализации

1. Зафиксировать изменения в основном implementation plan и добавить failing tests для инвариантов.
2. Ввести command-safety primitives и общий command plan.
3. Реализовать схему/миграции и атомарный job lifecycle.
4. Реализовать TOFU probe/confirm и SSH disconnect semantics.
5. Реализовать authoritative discovery и previousState.
6. Реализовать preview snapshot и apply outcome.
7. Реализовать buffered logs и race-free SSE.
8. Добавить таблицы/state matrix, apply dialog, TOFU UI и bulk progress.
9. Добавить глобальный `/services`, accessibility и responsive проверки.
10. Завершить scheduler backoff, backup restore drill, E2E и документацию.

Каждый этап должен быть небольшим проверяемым PR без смены стека. Коммиты выполняются только при отдельном явном разрешении пользователя.

## 16. Критерии приёмки уточнений

- Частичный discovery не переводит затронутые сервисы в missing.
- Повторно найденный enabled-сервис остаётся enabled.
- Ни один stale preview не выполняет мутирующую команду.
- При failed build после pull UI явно сообщает о частичном изменении.
- После SSH disconnect apply не повторяется автоматически.
- Queued apply отменяется, running apply не отменяется.
- В race-тестах не возникает двух running jobs на сервер и terminal state не перезаписывается.
- SSE не теряет и не дублирует записи между backlog и live.
- Медленный SSE-клиент не приводит к неограниченному росту памяти.
- Первичный TOFU probe не выполняет publickey auth; mismatch не выполняет команды.
- Bulk показывает результат каждого элемента.
- Глобальный `/services` сохраняет фильтры через URL.
- Таблицы различают loading/empty/error/stale/unknown.
- Keyboard-only и RU/EN сценарии проходят на поддерживаемых размерах окна и в обеих темах.
- Backup восстанавливается в проверяемом restore drill.
- Все исходные MVP-ограничения остаются в силе.
