# Updater

Self-hosted, single-administrator dashboard for updating services on a small
fleet of Linux servers over SSH. The application is agentless: it connects from
one central host, discovers Compose projects, Git checkouts, systemd units and
standalone containers, shows available updates, and applies an explicitly
confirmed command plan.

## Scope and safety model

- One application instance and one SQLite database. No horizontal scaling.
- **No automatic apply and no automatic rollback.** Every update is queued only
  after the administrator reviews the preview and confirms it.
- A running apply cannot be cancelled; a queued apply can. A failed build or
  restart may leave remote files partially changed, and the UI says so.
- Standalone containers are monitoring-only in this MVP.
- Docker update detection reads the manifest-list/index digest directly from
  the registry over HTTPS. Only allowlisted public registries are queried:
  Docker Hub (`registry-1.docker.io`, with anonymous `auth.docker.io` tokens)
  is supported in this MVP. Custom, private and authenticated registries are
  never contacted and remain `unknown`, so image strings cannot reach internal
  HTTPS services. Manifest and token responses are size-capped and redirects
  are restricted to the same allowlisted host.
- SSH private keys live only as files in `KEYS_DIR`; the database stores only
  the key file name and optional metadata. Encrypted passphrases are stored in
  SQLite with AES-256-GCM and are never returned by the API. Keys must be owned
  by the runtime user with mode `0600`.
- Servers can authenticate with an SSH username/password instead of a key. The
  password is encrypted at rest in SQLite with AES-256-GCM/HKDF, domain
  separated from key passphrases and bound to the server id. Plaintext
  passwords are never returned by the API, written to job payloads/logs, or
  persisted; password authentication still runs only after host-key TOFU.
- Trust on first use (TOFU): the first probe is host-key-only. A server is saved
  only after the administrator confirms the SHA256 fingerprint out of band. A
  changed host key blocks authentication and every remote command until a new
  probe is explicitly confirmed.

## Requirements

- Docker Engine and Docker Compose v2 for deployment.
- Node.js 22 for development, tests and E2E.
- Network SSH access from the Updater host to every managed server.
- Either an SSH private key per credential or an SSH password. Upload keys
  through the **SSH keys** (`/keys`) page or place unencrypted files directly in
  `KEYS_DIR`. Passphrase-protected keys must be uploaded through the UI so the
  passphrase can be stored encrypted. Password authentication is configured
  directly in the server form.

## Configuration

Required:

| Variable         | Requirement                                              |
| ---------------- | -------------------------------------------------------- |
| `ADMIN_PASSWORD` | At least 12 characters. Used for the single admin login. |
| `SESSION_SECRET` | At least 32 characters. Signs the HttpOnly session JWT.  |

Optional application variables:

| Variable                | Default                | Meaning                                                       |
| ----------------------- | ---------------------- | ------------------------------------------------------------- |
| `DATABASE_PATH`         | `/app/data/updater.db` | SQLite database path.                                         |
| `KEYS_DIR`              | `/app/keys`            | Directory containing SSH private keys.                        |
| `KEY_ENCRYPTION_SECRET` | `SESSION_SECRET`       | Optional >= 32 char secret for stored SSH secrets.            |
| `MIGRATIONS_DIR`        | `/app/drizzle`         | Drizzle migration folder shipped in the image.                |
| `TZ`                    | `UTC`                  | Scheduler timezone (IANA name).                               |
| `COOKIE_SECURE`         | `true`                 | Secure flag on the session cookie. Use `true` with HTTPS.     |
| `TRUST_PROXY`           | `false`                | Trust one reverse proxy for `X-Forwarded-For`/proto.          |
| `PORT`                  | `3000`                 | Application listen port inside the container.                 |
| `LOG_LEVEL`             | `info`                 | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`. |

Compose-only variables (not read by the app process):

| Variable    | Default     | Meaning                                                       |
| ----------- | ----------- | ------------------------------------------------------------- |
| `BIND_ADDR` | `127.0.0.1` | Host interface for the published port. Prefer loopback + TLS. |
| `APP_PORT`  | `3000`      | Host port that maps to container port 3000.                   |

Never commit a real `.env`. Start from `.env.example`, then generate **both**
required secrets before the first start. The example leaves both empty, and
Compose's `${VAR:?}` interpolation refuses to start with an unset or empty value.

```bash
cp .env.example .env
openssl rand -base64 24   # paste the output into ADMIN_PASSWORD (>= 12 chars)
openssl rand -base64 48   # paste the output into SESSION_SECRET (>= 32 chars)
openssl rand -base64 48   # optional: paste into KEY_ENCRYPTION_SECRET (>= 32 chars)
chmod 600 .env
```

Do not reuse either value across deployments. Example `.env` values intentionally
look like `ADMIN_PASSWORD=` and are not valid credentials on their own.

Only set `TRUST_PROXY=true` when the application is reachable **exclusively**
through one trusted reverse proxy. Otherwise a client could spoof its address.
`COOKIE_SECURE=false` is only appropriate for direct HTTP access on a trusted
LAN; a TLS reverse proxy is recommended instead.

## Deploy with Docker Compose

The image is a multi-stage `node:22-bookworm-slim` build. It compiles
`better-sqlite3`, builds Next.js in `standalone` mode, and runs `server.js` as
uid 1001 with `data/` and `keys/` mounted from the host.

```bash
# The container runs as uid/gid 1001; create both directories with that owner.
sudo install -d -m 700 -o 1001 -g 1001 data keys

docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:3000/api/health
```

The health endpoint returns `{"status":"ok"}` only after the runtime, database,
migrations and recovery have initialized. Compose and the image both use a
`node -e fetch(...)` healthcheck.

To expose the dashboard on a trusted LAN without TLS (not recommended):

```bash
BIND_ADDR=0.0.0.0 COOKIE_SECURE=false docker compose up -d
```

### Caddy reverse proxy example

Keep the published port on loopback and terminate TLS in Caddy:

```caddyfile
updater.example.lan {
  encode zstd gzip
  reverse_proxy 127.0.0.1:3000 {
    flush_interval -1
  }
}
```

`flush_interval -1` disables proxy buffering for the SSE log stream. With HTTPS
keep `COOKIE_SECURE=true`. If Caddy is the only entry point and you need real
client IPs for rate limiting, set `TRUST_PROXY=true`.

### Adding SSH keys

The recommended path is the **SSH keys** page (`/keys`). It accepts a file or
pasted private key, an optional passphrase, and lists only safe metadata. The
private key is written to `KEYS_DIR` with mode `0600`; key contents and
passphrases are never returned by the API. A key that is used by a server cannot
be deleted until that server is changed or removed.

Encrypted passphrases are stored in SQLite using AES-256-GCM. The encryption key
is derived with HKDF-SHA256 from `KEY_ENCRYPTION_SECRET`, or from
`SESSION_SECRET` when it is unset. Changing that secret makes existing stored
passphrases unreadable; upload those keys again to continue using them. The
database backup therefore contains encrypted passphrases.

You can still install an unencrypted key manually. The container runs as
uid/gid 1001. Install the directory and key with that ownership and restrictive
modes, otherwise the app cannot read the key and reports `KEY_NOT_FOUND`:

```bash
sudo install -d -m 700 -o 1001 -g 1001 keys
sudo install -m 600 -o 1001 -g 1001 /path/to/id_ed25519 keys/id_ed25519

# Prove the runtime uid can read the file and check exact ownership/modes.
sudo -u '#1001' test -r keys/id_ed25519 && echo "readable by uid 1001"
stat -c '%u:%g %a %n' keys keys/id_ed25519
# expected: 1001:1001 700 keys
# expected: 1001:1001 600 keys/id_ed25519
```

The server form lists files found in `KEYS_DIR`. Key traversal, symlink escapes
and group/world-readable keys are rejected. After adding a server, compare the
proposed SHA256 fingerprint with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`
run on the managed host, then confirm it in the UI.

### SSH password authentication

The server form offers **SSH key** and **Password** authentication. A new
password server requires a non-empty password (up to 1024 UTF-8 bytes; spaces
and punctuation are preserved). On edit, leaving the password field blank keeps
the stored password; switching to key authentication requires a key and clears
the stored password, and switching to password requires a new password.

The password is encrypted with AES-256-GCM before the server row is created.
HKDF-SHA256 derives a key from `KEY_ENCRYPTION_SECRET` (or `SESSION_SECRET`)
using a password-specific `info` value, so password ciphertext cannot be
confused with key passphrases. A random 12-byte IV is used per value and the
server id is authenticated as AAD. The plaintext exists only in memory at the
connection boundary. The API exposes only `authMethod` and `hasPassword`.

Create, credential-changing edits and confirmations authenticate with the new
credential before persistence; failed authentication leaves the stored row
unchanged. Host/port changes still follow the probe → PATCH → confirm flow and
clear the confirmed fingerprint until a new key is confirmed. A host/port change
combined with a key or password change is rejected: confirm the new identity
first, then update credentials in a separate edit. Workers, scans, checks,
applies and APT jobs resolve the server's auth method and decrypt the password
immediately before opening the connection. Decryption therefore happens before
the host-key handshake, but no SSH authentication or remote command is attempted
until the stored host key has been verified.

Changing `KEY_ENCRYPTION_SECRET` also makes stored passwords unreadable. The
database backup contains encrypted passwords, so protect it together with the
encryption secret. To rotate the secret for password servers, set the new
password on each affected server while the old secret is still active, or
re-enter all passwords after rotation.

### systemd and TorrServer updates

Standalone systemd services can report real update availability through two
optional, admin-authored fields in the service config editor:

- **Installed version command** prints the version currently running, for
  example `/opt/app/app --version`.
- **Latest version command** prints the latest available version, for example
  `curl -fsSL https://example.invalid/releases/latest`.

Both fields are required for an update check. Each command runs on the target
host through the normal executor under `LC_ALL=C`, with a bounded timeout and
output size; the update command is never run during a check. The first
non-empty trimmed output line is compared; an output line longer than 200
characters or containing control characters is rejected as invalid. Equal
values produce `ok`, different values produce `update_available`, and command
failures, empty output, truncation or a single configured command produce
`unknown` rather than a false `ok`. Version commands are read-only and run as
the SSH account; add an explicit `sudo -n` only when they need root. A
repository-linked systemd service keeps using the Git check.

Discovery automatically recognizes the official TorrServer installer layout
only when `ExecStart` is a safe executable under
`/opt/torrserver/TorrServer-*` (including `-gst` builds). The unit name alone is
not enough, so a service merely named `torrserver` with another executable is
left untouched. The official unit may have no `WorkingDirectory`; discovery
then uses the executable's `/opt/torrserver` directory. It reads `ExecStart`
and `User` from `systemctl show` and prefills only that service's config:

- installed version: the discovered executable with `--version`, taking the
  second field (`MatriX.NNN`)
- latest version: `curl` against
  `https://api.github.com/repos/YouROK/TorrServer/releases?per_page=100`,
  taking the first `MatriX.*` release tag
- update: download
  `https://raw.githubusercontent.com/YouROK/TorrServer/master/installTorrServerLinux.sh`
  to a private temporary file and run `bash "$tmp" --update --silent`,
  followed by `--root` only when the unit runs as root (unset `User` means
  root). The temporary file is removed with a trap.

The whole TorrServer update is wrapped in one `bash -c`, so the existing
root/`sudo -n` privilege wrapper elevates the entire compound command rather
than only its first step. Applying still uses the normal immutable plan:
`updateCommand` runs once, then exactly one `systemctl restart`, and the
post-apply recheck reads the version commands again. No preset is created for
other units, and the service is never enabled automatically.

Limitations: the preset is skipped when `ExecStart` is missing, cannot be
parsed safely, or is outside `/opt/torrserver/TorrServer-*`; no command is
guessed. A non-root service user only omits `--root`; no `--user` flag or
custom ownership is generated, so review the installer behavior for that user.
TorrServer update availability is only meaningful when its `--version` output
is parseable as `MatriX.NNN`. The installer is fetched from the upstream
`master` branch without a pinned checksum, so review the generated command if
that is not acceptable in your environment. TorrServer's Docker Hub images are
unrelated to this standalone systemd check.

### LAN server discovery

Settings → Discovery → **Scan networks** accepts one `CIDR [PORT]` pair per
line; the port defaults to `22` when omitted. Up to eight unique pairs are
stored and normalized to the network address. Only private, loopback and
link-local IPv4 ranges are allowed, and the prefix must be `/24`–`/32`:

```text
192.168.1.0/24 22
10.10.0.0/24 2222
```

The add-server dialog offers **Network scan** only for a new server. It can scan
exactly the configured `CIDR:PORT` pairs; arbitrary networks, ports and parallel
scans are rejected. The scan only opens TCP connections and never sends SSH
keys, authenticates or reads banners. Results are candidates, not trusted
servers: selecting a host only fills the host and port, after which the normal
host-key probe and explicit fingerprint confirmation are still required. Results
are not stored.

Scanning runs from the application container through the Docker bridge. Outbound
access to the target LAN must be allowed; a host firewall that drops those
connections produces an empty result rather than an error. Host networking is
not required. There is no environment variable for scan networks — configure
them in Settings.

## Backups

SQLite runs in WAL mode. Back up with SQLite's online backup command, not by
copying a live database file. The database backup includes encrypted SSH
passphrases and passwords, so protect it together with the encryption secret:

```bash
mkdir -p backups
sqlite3 data/updater.db ".backup 'backups/updater-$(date +%F).db'"
chmod 600 backups/updater-*.db
```

Restore only while the application is stopped; see
[`docs/runbooks/backup-restore.md`](docs/runbooks/backup-restore.md) for the full
drill, `-wal`/`-shm` handling, migrations and health verification. Run the
automated restore drill with:

```bash
npm run test:backup-restore
```

## Local development

```bash
# Node.js 22
npm ci
npm run dev
```

Required environment for local runs: `ADMIN_PASSWORD`, `SESSION_SECRET`, and
usually `COOKIE_SECURE=false` plus `DATABASE_PATH`/`KEYS_DIR` pointing at local
directories. `KEY_ENCRYPTION_SECRET` is optional and falls back to
`SESSION_SECRET`. The app applies pending Drizzle migrations at startup.

Verification commands:

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
npm run test:backup-restore
npm run build
npm run test:e2e
```

The Playwright suite starts a real production Next.js server on `127.0.0.1:3100`
with a temporary SQLite database, a `0600` test key and an in-process mock SSH
server. It never contacts a real LAN host. Run `npm run build` before
`npm run test:e2e`; the suite uses the production build and does not compile the
app itself. Install Chromium once with `npx playwright install chromium`.

The E2E environment intentionally enables `TRUST_PROXY` so each isolated browser
context can use its own synthetic client IP without sharing rate-limit buckets;
this is test-only and not a deployment recommendation.

## CI

`.github/workflows/ci.yml` runs on Node 22:

1. `npm ci`, `format:check`, `lint`, `typecheck`, `test`,
   `test:backup-restore`, `build`, `docker build`.
2. A separate Chromium job builds the app and runs the Playwright E2E suite.

## Operational notes

- The app is the only writer and should run as a single replica.
- Active jobs at startup are marked `interrupted`; they are never retried
  automatically.
- Logs, job payloads and downloaded logs may contain sensitive command output and
  are available only to the authenticated administrator. Downloaded logs are
  plain text: ANSI terminal control sequences are stripped.
- Deleting a server cascades its services, jobs and history.
- This project does not provide notifications, multiple users, automatic
  rollback, or self-update of the dashboard.
