# Backup & Restore Runbook (FR-CC-04)

Custotal runs on PostgreSQL 18, delivered as the `db` service of
`docker/compose.yaml`. Backups are full database dumps in PostgreSQL custom
format (`-Fc`), produced by `pg_dump` **inside that container** and copied out to
the host — no PostgreSQL client tools are installed or required on the host.

## Schedule

`pnpm docker:backup` (`scripts/docker-backup.ts`) is the supported path for the
Compose stack. One run:

1. Dumps the database inside the `db` container with
   `pg_dump --format=custom --no-owner`.
2. Copies the dump to `BACKUP_DIR/custotal-<timestamp>.dump` (default `./backups`)
   using `docker compose cp`.
3. Prunes dumps older than `BACKUP_RETENTION_DAYS` (default 30).

Schedule it externally so it keeps running when the app is down:

```powershell
# Windows Task Scheduler — daily
pnpm docker:backup
```

```bash
# cron — every day at 02:00
0 2 * * * cd /srv/custotal && pnpm docker:backup
```

Without Node and pnpm, run the two steps directly. `--env-file` and `-f` are both
required; Compose only auto-discovers a file named `.env`.

```bash
docker compose -f docker/compose.yaml --env-file .env.docker exec -T db \
  sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --file=/tmp/backup.dump'
docker compose -f docker/compose.yaml --env-file .env.docker cp db:/tmp/backup.dump ./backups/
```

Credentials are never parsed, printed, or passed through `argv`: the commands run
inside the container, where `POSTGRES_USER` and `POSTGRES_DB` are already set.

## Restore Procedure (verified on staging before launch sign-off)

A restore **replaces the contents of the target database**. The commands below
act on the database the Compose stack manages; to restore somewhere else, point
`DATABASE_URL_OVERRIDE` at it instead.

```bash
COMPOSE="docker compose -f docker/compose.yaml --env-file .env.docker"

# 1. Stop the API so no connection survives the restore.
$COMPOSE stop api

# 2. Copy the dump into the container (newest in ./backups by default).
$COMPOSE cp "$(ls -t backups/custotal-*.dump | head -1)" db:/tmp/restore.dump

# 3. Recreate the database so the restore starts clean. `--force` terminates any
#    connection still open.
$COMPOSE exec -T db sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'

# 4. Restore the dump.
$COMPOSE exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner /tmp/restore.dump'

# 5. Verify.
$COMPOSE exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT count(*) FROM \"Contact\";"'

# 6. Restart. The one-shot `migrate` job re-runs `migrate deploy`, which is a
#    no-op when the restored schema is already current.
$COMPOSE up -d
```

Step 2 in PowerShell (no `ls`, and a binary redirect would corrupt the dump —
always use `cp`):

```powershell
$dump = Get-ChildItem backups\custotal-*.dump | Sort-Object LastWriteTime -Descending | Select-Object -First 1
docker compose -f docker/compose.yaml --env-file .env.docker cp $dump.FullName db:/tmp/restore.dump
```

For the **development** stack the service is the same but the project and env
file differ — use the dev overlay and the workspace-root `.env`:

```bash
docker compose -f docker/compose.yaml -f docker/compose.dev.yaml --env-file .env exec -T db ...
```

## Test procedure (launch gate)

The acceptance criteria require the restore procedure to be executed and
documented on staging at least once before launch. Restore into a scratch
database rather than over the live one:

```bash
COMPOSE="docker compose -f docker/compose.yaml --env-file .env.docker"

# 1. Produce a dump.
pnpm docker:backup

# 2. Create a scratch database and restore into it.
$COMPOSE exec -T db sh -c 'createdb -U "$POSTGRES_USER" custotal_restore_check'
$COMPOSE cp backups/custotal-<timestamp>.dump db:/tmp/restore.dump
$COMPOSE exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d custotal_restore_check --no-owner /tmp/restore.dump'

# 3. Compare row counts between source and restored database.
$COMPOSE exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT count(*) FROM \"Contact\";"'
$COMPOSE exec -T db sh -c 'psql -U "$POSTGRES_USER" -d custotal_restore_check -c "SELECT count(*) FROM \"Contact\";"'

# 4. Clean up the scratch database.
$COMPOSE exec -T db sh -c 'dropdb -U "$POSTGRES_USER" custotal_restore_check'
```

Spot-check one record between the two databases as well; matching counts alone do
not prove faithful content.

## Purge (FR-CC-05)

Soft-deleted records are purged after 30 days. The backend schedules this
**in-process**: once it is listening it arms a daily timer that runs the purge at
`MAINTENANCE_PURGE_HOUR:MAINTENANCE_PURGE_MINUTE` (server-local, default 02:00).
Records still referenced by other records are kept, so a blocked record is simply
retried on the next run.
Set `MAINTENANCE_PURGE_ENABLED=false` to disable the timer when an external
scheduler runs `scripts/purge.ts` / `pnpm purge` instead.

The job drains expired candidates in bounded batches (`PURGE_BATCH_SIZE`, default 500) so a large first-run backlog cannot spike memory or hold long locks. It is
safe to re-run: deleting already-removed rows is a no-op.

`pnpm purge` connects through the API's own Prisma client and the derived
`DATABASE_URL`, so it needs no PostgreSQL client tools.

## Scheduling the backup (launch-blocking)

The purge schedules itself; the **backup is external** because it must run even
when the application is down. Schedule `pnpm docker:backup` once per day:

- **Windows Task Scheduler** — daily trigger running `pnpm docker:backup` from the
  repository root.
- **cron** — `0 2 * * * cd /srv/custotal && pnpm docker:backup`.

If you prefer one external scheduler for both, `pnpm maintenance` still chains
backup + purge — but it uses the host-`pg_dump` path (`pnpm backup`), so it
requires `pg_dump` on `PATH` and is intended for a database outside this Compose
stack. When using it, set `MAINTENANCE_PURGE_ENABLED=false` so the purge is not
also run in-process.

Confirm the dump files accumulate in `BACKUP_DIR` and that files older than
`BACKUP_RETENTION_DAYS` (default 30) are pruned.

## Sign-off (launch gate)

The FR-CC-04 acceptance criterion requires the restore test above to be
executed and recorded before launch. Paste the completed record into the launch
checklist:

| Check                                                             | Done | Date | Operator | Notes |
| ----------------------------------------------------------------- | ---- | ---- | -------- | ----- |
| Daily backup scheduled and producing dumps                        | [ ]  |      |          |       |
| In-process purge verified (`MAINTENANCE_PURGE_HOUR`:`MINUTE`)     | [ ]  |      |          |       |
| Restore executed against a scratch/staging database               | [ ]  |      |          |       |
| Row counts and spot-checked record match the source               | [ ]  |      |          |       |
| Restore runbook updated with any deviations found during the test | [ ]  |      |          |       |
