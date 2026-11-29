# Updater Dashboard

Self-hosted dashboard for discovering and updating services on Debian/Ubuntu
servers over SSH. It shows what can be updated, what is already up to date and
what failed. Updates are applied only after an explicit administrator action,
with live logs and history.

One Next.js process serves the UI, API, job queue, in-process worker, scheduler
and SQLite database. There are no agents on managed servers.

## Requirements

- Docker Engine and Compose v2 on the dashboard host (target: `192.168.1.110`)
- Network access from the dashboard container to managed servers on SSH
- An SSH user that is root or has passwordless `sudo` for `apt`/`systemctl`
- Debian/Ubuntu targets with systemd, Docker Engine and Compose v2

## Quick start with Docker Compose

```bash
cp .env.example .env
# Edit .env and replace both placeholders.
mkdir -p data keys
chown -R 1001:1001 data keys
chmod 700 keys
docker compose up -d --build
docker compose ps
curl -fsS "http://127.0.0.1:${APP_PORT:-3000}/api/health"
```

The health endpoint returns `{"status":"ok"}` once the database is reachable.
Migrations run automatically at startup; run exactly one application replica.

## Configuration

All runtime configuration comes from `.env` (Compose interpolation). Secrets
are never copied into the image or committed to the repository.

| Variable         | Required | Default                | Purpose                                          |
| ---------------- | -------- | ---------------------- | ------------------------------------------------ |
| `ADMIN_PASSWORD` | yes      | —                      | Administrator password, at least 12 characters   |
| `SESSION_SECRET` | yes      | —                      | JWT signing secret, at least 32 characters       |
| `DATABASE_PATH`  | no       | `/app/data/updater.db` | SQLite file inside the container                 |
| `KEYS_DIR`       | no       | `/app/keys`            | Read-only SSH key directory inside the container |
| `MIGRATIONS_DIR` | no       | `/app/drizzle`         | Drizzle migrations copied into the image         |
| `BIND_ADDR`      | no       | `127.0.0.1`            | Host interface for the published port            |
| `APP_PORT`       | no       | `3000`                 | Host port for the published container port       |
| `PORT`           | no       | `3000`                 | Port the app listens on inside the container     |
| `COOKIE_SECURE`  | no       | `true`                 | Secure session cookie flag (requires HTTPS)      |
| `TIMEZONE`       | no       | `UTC`                  | IANA timezone for the scheduler and UI           |
| `TZ`             | no       | `UTC`                  | Process timezone                                 |
| `LOG_LEVEL`      | no       | `info`                 | pino log level                                   |

Generate a session secret with:

```bash
openssl rand -hex 32
```

`COOKIE_SECURE=true` requires HTTPS in the browser. For direct HTTP access on a
trusted LAN set `COOKIE_SECURE=false`; a TLS reverse proxy is the recommended
alternative.

## SSH keys

Only files in the mounted `KEYS_DIR` are used. The database stores the filename,
never the key material.

```bash
cp ~/.ssh/id_ed25519 ./keys/prod-web
chmod 600 ./keys/prod-web
chown 1001:1001 ./keys/prod-web
```

The container mounts `./keys` read-only. The app rejects key files that are
readable by group or others, symlinks that escape the directory, and
passphrase-protected keys. The host key is trust-on-first-use: adding a server
shows its SHA256 fingerprint, and the administrator must confirm it. A later
mismatch blocks the connection before any command runs.

## Direct LAN access

For the dashboard to be reachable directly on the LAN:

```dotenv
BIND_ADDR=0.0.0.0
COOKIE_SECURE=false
```

This exposes the password-protected dashboard over plain HTTP. Prefer the
reverse-proxy setup below. Never expose the port directly to the public
internet.

## TLS reverse proxy with Caddy on 192.168.1.110

Keep `BIND_ADDR=127.0.0.1`, point Caddy at `127.0.0.1:3000`, and use a locally
trusted certificate (or a real domain). With `tls internal`, every client must
trust Caddy's local CA; a real domain with a public certificate avoids that
step. Example `Caddyfile`:

```caddyfile
dashboard.lan {
    tls internal
    reverse_proxy 127.0.0.1:3000 {
        flush_interval -1
    }
}
```

`flush_interval -1` keeps Server-Sent Events (job logs) unbuffered. The app also
sends `X-Accel-Buffering: no`. With this setup keep `COOKIE_SECURE=true`.

## Backup and restore

SQLite runs in WAL mode. A consistent online backup (the host needs the
`sqlite3` CLI, for example from the `sqlite3` package):

```bash
mkdir -p backup
sqlite3 ./data/updater.db ".backup './backup/updater-$(date +%F).db'"
```

Keep the SSH key directory in the same backup rotation:

```bash
tar -czf "./backup/keys-$(date +%F).tar.gz" keys
```

Restore:

```bash
docker compose stop updater
rm -f data/updater.db data/updater.db-wal data/updater.db-shm
cp backup/updater-YYYY-MM-DD.db data/updater.db
chown 1001:1001 data/updater.db
docker compose start updater
```

Back up both the database and `keys/`: the database is useless without the
matching keys. Store backups with mode `0600` and protect them like the originals.

## Updating the dashboard

```bash
git pull
docker compose up -d --build
```

Jobs that were `running` when the old process stopped become `interrupted` after
restart and are never retried automatically. Use the **Retry** button on the job
page if appropriate.

## Safety model

- Updates are applied only after explicit confirmation; there is no scheduled
  automatic apply.
- There is **no automatic rollback**. If a git pull succeeds but the build fails,
  files on the server are already updated while the old service keeps running.
- Standalone containers are monitoring-only; move them to Compose or update them
  manually.
- Only Debian/Ubuntu `apt` is supported. `apt` upgrades keep existing config files
  (`--force-confold`) and never reboot automatically.
- All actions are recorded as jobs with logs; check history is retained according
  to the settings page.

## Development and tests

Node.js 22 is required.

```bash
npm ci
npm run dev
```

Full verification matrix:

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
docker build -t updater:test .
npx playwright install chromium
npx playwright test
```

Playwright starts an isolated stack in `tests/e2e/global-setup.ts`: a temporary
SQLite database under `.e2e/`, generated SSH keys with mode `0600`, a mock SSH
server implemented with `ssh2.Server`, and the production server with
`COOKIE_SECURE=false`. No real server or real key is contacted. The suite covers
login and rate limiting, server creation with fingerprint confirmation, a
mismatched host key, scan → enable → check → apply with live logs, bulk checks,
and RU/EN switching.

CI (`.github/workflows/ci.yml`) runs format, lint, typecheck, unit/integration
tests, the production build, `docker build`, and the Chromium E2E job on Node 22.
