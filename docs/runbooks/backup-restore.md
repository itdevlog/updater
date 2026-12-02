# Backup and restore runbook

This runbook covers the SQLite database used by Updater. It is an operational
procedure; the application intentionally has no backup or rollback UI.

## Invariants

- The database runs in WAL mode with `-wal` and `-shm` sidecar files.
- A live file copy is **not** a valid backup. Use SQLite `.backup`, which creates
  a consistent single-file snapshot including committed WAL content.
- Restore only while the application is stopped. Never replace a live database
  file underneath a running process.
- Restore the database **and** its `-wal`/`-shm` set as one unit. If you replace
  only `updater.db` while stale `updater.db-wal`/`updater.db-shm` files remain,
  SQLite may replay unrelated WAL frames.
- There is no automatic rollback of application updates or of a failed restore.
  Keep the previous database set until the restored instance passes the checks
  below.

## 1. Create a backup

Docker Compose deployment (database is bind-mounted at `./data`):

```bash
mkdir -p backups
chmod 700 backups
sqlite3 ./data/updater.db ".backup './backups/updater-$(date +%F-%H%M).db'"
chmod 600 backups/updater-*.db
```

If `sqlite3` is not installed on the host, run it inside a temporary container
with the data directory mounted read-only:

```bash
docker run --rm \
  -v "$PWD/data:/data:ro" \
  -v "$PWD/backups:/backups" \
  --entrypoint sh alpine:3.20 \
  -c "apk add --no-cache sqlite && sqlite3 /data/updater.db \".backup '/backups/updater-$(date +%F-%H%M).db'\""
```

Verify the snapshot before relying on it:

```bash
sqlite3 backups/updater-YYYY-MM-DD-HHMM.db "PRAGMA integrity_check;"
# expected: ok
sqlite3 backups/updater-YYYY-MM-DD-HHMM.db "select count(*) from servers;"
```

Store backups with restrictive permissions (`0600`) and keep them off the
Updater host where possible. They contain job logs, server metadata and command
output.

Recommended schedule: a daily cron/systemd timer on the host, followed by
`PRAGMA integrity_check` and retention of a bounded number of copies.

## 2. Restore drill (required after deployment)

Run this on a maintenance window, or against a copy of production data.

1. Announce/maintenance-lock the dashboard and wait for active jobs to finish or
   accept that they will become `interrupted` at the next startup.
2. Stop the application:

   ```bash
   docker compose stop updater
   docker compose ps          # updater must not be running
   ```

3. Preserve the whole current database set (main file plus WAL/SHM):

   ```bash
   stamp=$(date +%F-%H%M)
   mkdir -p data/pre-restore-$stamp
   mv data/updater.db data/updater.db-wal data/updater.db-shm \
      data/pre-restore-$stamp/ 2>/dev/null || true
   ```

   Missing sidecars are normal when no connection is open; moving all three
   together is what prevents mixing old WAL frames with a restored main file.

4. Copy the chosen backup into place and fix ownership/permissions. The
   container runs as uid/gid `1001`:

   ```bash
   install -o 1001 -g 1001 -m 600 backups/updater-YYYY-MM-DD-HHMM.db data/updater.db
   chmod 700 data
   ```

   Do not copy `-wal`/`-shm` files from the backup directory: `.backup` produced
   a self-contained database. The application will create fresh sidecars.

5. Check the restored file before starting:

   ```bash
   sqlite3 data/updater.db "PRAGMA integrity_check;"
   # expected: ok
   sqlite3 data/updater.db "select count(*) from servers;"
   ```

6. Start the application. Pending Drizzle migrations run automatically before
   the worker and scheduler start:

   ```bash
   docker compose up -d
   docker compose logs --tail=100 updater
   ```

7. Verify readiness and the UI:

   ```bash
   curl -fsS http://127.0.0.1:3000/api/health
   # expected: {"status":"ok"}
   docker compose ps          # health status must become healthy
   ```

   Log in, open **Servers**, **Services** and **Jobs**, and confirm expected
   counts and recent history. Check that any seeded/running job is now
   `interrupted` and that no replacement job was created automatically.

8. If any check fails, stop the app and restore the preserved set from
   `data/pre-restore-$stamp/` (main file plus any sidecars), then start again.
   This manual step is the rollback; the dashboard does not do it for you.

## 3. Startup/recovery semantics

- Migrations are applied once at startup, before worker/scheduler startup.
- Jobs left in `running` state by an unclean shutdown are marked `interrupted`.
  They are not retried. An operator must start a new check/apply explicitly.
- A successful healthcheck means the runtime opened the database, migrations
  completed and recovery finished. It does not prove every restored row is
  semantically current; the UI spot-check above covers that.

## 4. Automated drill

`npm run test:backup-restore` creates a temporary WAL-mode file database with
the real migration schema and data, runs better-sqlite3 `backup()`, restores the
logical backup to a new path, runs `PRAGMA integrity_check` on both, and reads
the data back. CI runs this on every change.

## 5. Troubleshooting

| Symptom                           | Check                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Container unhealthy after restore | `docker compose logs updater`; verify file owner is `1001:1001` and mode `0600`; run `integrity_check`.      |
| `database is locked`              | Only one app instance may run; ensure no restore process holds the file.                                     |
| Stale WAL suspicion               | Stop the app, move `updater.db`, `updater.db-wal`, `updater.db-shm` together, restore from `.backup`, start. |
| Migration failure                 | Do not edit the database manually; restore the pre-restore set and inspect the migration log.                |
| Lost recent data                  | Restore is only as fresh as the last backup; `.backup` includes committed WAL data at backup time.           |
