# Backup & Restore Runbook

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

Schedule it externally so it keeps running when the app is down. Task
registration and the proof that the task actually runs are in
[Scheduling the backup](#scheduling-the-backup-launch-blocking).

```bash
# cron — every day at 02:00
0 2 * * * cd <install-dir> && pnpm docker:backup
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

### The in-stack scheduler (optional)

The stack can schedule the dump itself, so a host without cron, Task Scheduler or
Node still has a working backup. It is an opt-in fifth service: `pnpm docker:up`
does not start it, `pnpm docker:backup:up` does.

| Behaviour           | Setting                 | Default                                   |
| ------------------- | ----------------------- | ----------------------------------------- |
| Loop interval       | `BACKUP_INTERVAL_HOURS` | `24` (first run immediate)                |
| Retention window    | `BACKUP_RETENTION_DAYS` | `30`                                      |
| Retry after failure | `BACKUP_RETRY_SECONDS`  | `300`                                     |
| Unhealthy after     | `BACKUP_MAX_AGE_HOURS`  | `48`                                      |
| Host directory      | `BACKUP_HOST_DIR`       | `../backups` from `docker/` = `./backups` |

- It writes into the same host directory as `pnpm docker:backup`, deliberately
  outside the Docker volume so `docker compose down -v` cannot delete it.
- Each dump is written to a hidden `.part` file, verified with
  `pg_restore --list`, and only then renamed into place. A truncated dump is
  never visible to retention, the healthcheck or an operator's listing.
- Retention runs only after a successful dump, and a failed cycle retries in
  `BACKUP_RETRY_SECONDS` rather than waiting a whole interval.
- The container reports **unhealthy** when the newest dump is older than
  `BACKUP_MAX_AGE_HOURS`; `pnpm docker:ps` is therefore a backup check too.
  `pnpm run doctor` checks the newest dump's age independently.
- On Linux the service writes as root, so dumps arrive mode 600: retrieve one
  with `docker compose -f docker/compose.yaml --env-file .env.docker cp
backup:/backups/<file> ./backups/`, or read it as root. `pnpm drill:restore`
  handles this automatically by reading the dump inside a container.
- `pnpm docker:backup:logs` follows the scheduler's log; `pnpm docker:backup:stop`
  stops it without stopping the rest of the stack.

**Use one scheduler.** Running the in-stack service _and_ an external cron entry
for `pnpm docker:backup` means two writers into one directory, two prunes and
twice the disk:

```bash
# Either the service:
pnpm docker:backup:up

# Or the host scheduler (cron / Task Scheduler) below — not both.
```

### Which stack does it target?

`pnpm docker:backup` always drives the **deployment** project declared by
`docker/compose.yaml` (`name: custotal`, env file `.env.docker`). To exercise the
same script against the **development** stack that `pnpm docker:dev` starts,
override only the Compose project name:

```powershell
$env:COMPOSE_PROJECT_NAME = 'custotal-dev'
pnpm docker:backup
```

```bash
COMPOSE_PROJECT_NAME=custotal-dev pnpm docker:backup
```

`.env.docker` must still exist — the script passes it to Compose — but the dev
containers read their settings from `.env`, so nothing from it reaches them. The
dump, the copy and the prune all behave exactly as in production, which is why the
rehearsal below is a faithful test of that path.

## Restore Procedure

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
documented at least once before launch, and quarterly afterwards. Record every
drill in [the restore drill log](../../../docs/restore-drill-log.md).

**Run the scripted drill first.** It performs the whole procedure below — fresh
dump, scratch database, restore, every table's row count, one spot-checked
record, cleanup — and prints the sign-off row:

```bash
# Stop the API so the live counts cannot move during the comparison.
docker compose -f docker/compose.yaml --env-file .env.docker stop api
pnpm drill:restore --backup
pnpm docker:up
```

It refuses to touch the application database (the scratch name must end in
`_restore_check` and may never equal `POSTGRES_DB`), drops the scratch database
even when it fails, and reports `FAIL` against an empty database because an empty
restore proves nothing. The manual steps below remain the reference for what the
script does, and the fallback for an installation without Node.

Restore into a **scratch database** — never over the live one — and compare
every table plus one record's content; matching counts alone do not prove a
faithful restore.

Save the query below as `restore-check.sql` next to your `backups/` directory. It
counts every base table in the `public` schema, so a table added later is covered
without editing the query:

```sql
SELECT relname AS table_name,
       (xpath('/row/c/text()',
              query_to_xml(format('SELECT count(*) AS c FROM public.%I', relname),
                           false, true, '')))[1]::text::int AS rows
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND relname NOT LIKE '\_prisma%'
ORDER BY 1;
```

Run the commands from the repository root, where `backups/` and the query file
live. They target the development stack; for the deployment stack use
`--env-file .env.docker`, drop `-f docker/compose.dev.yaml`, and drop
`COMPOSE_PROJECT_NAME` from step 1.

```bash
COMPOSE="docker compose -f docker/compose.yaml -f docker/compose.dev.yaml --env-file .env"

# 1. Produce a dump.
COMPOSE_PROJECT_NAME=custotal-dev pnpm docker:backup

# 2. Create a scratch database and stage the dump and query inside the container.
$COMPOSE exec -T db sh -c 'createdb -U "$POSTGRES_USER" custotal_restore_check'
$COMPOSE cp "$(ls -t backups/custotal-*.dump | head -1)" db:/tmp/restore.dump
$COMPOSE cp restore-check.sql db:/tmp/restore-check.sql

# 3. Restore, then count both databases. The two listings must be identical.
$COMPOSE exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d custotal_restore_check --no-owner /tmp/restore.dump'
$COMPOSE exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /tmp/restore-check.sql'
$COMPOSE exec -T db sh -c 'psql -U "$POSTGRES_USER" -d custotal_restore_check -f /tmp/restore-check.sql'

# 4. Spot-check content: read the same row from both databases.
$COMPOSE exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT id, \"firstName\", \"lastName\", email, status, \"updatedAt\" FROM \"Contact\" ORDER BY \"createdAt\" LIMIT 1"'
$COMPOSE exec -T db sh -c 'psql -U "$POSTGRES_USER" -d custotal_restore_check -c "SELECT id, \"firstName\", \"lastName\", email, status, \"updatedAt\" FROM \"Contact\" ORDER BY \"createdAt\" LIMIT 1"'

# 5. Drop the scratch database and the staged files.
$COMPOSE exec -T db sh -c 'dropdb -U "$POSTGRES_USER" custotal_restore_check'
$COMPOSE exec -T db sh -c 'rm -f /tmp/restore.dump /tmp/restore-check.sql'
```

PowerShell has no `$(ls -t …)`; replace step 1 and the dump copy in step 2 with
the equivalent below. The repository root must be the working directory.

```powershell
$env:COMPOSE_PROJECT_NAME = 'custotal-dev'
pnpm docker:backup
$dump = Get-ChildItem backups\custotal-*.dump | Sort-Object LastWriteTime -Descending | Select-Object -First 1
docker compose -f docker/compose.yaml -f docker/compose.dev.yaml --env-file .env cp $dump.FullName db:/tmp/restore.dump
docker compose -f docker/compose.yaml -f docker/compose.dev.yaml --env-file .env cp restore-check.sql db:/tmp/restore-check.sql
```

If the target database is empty, the drill proves nothing: create a few synthetic
records — an account, a contact, an interaction — through the UI before the dump.
Never rehearse against customer data you are not allowed to copy.

## Purge

Soft-deleted records are purged after 30 days. The backend schedules this
**in-process**: once it is listening it arms a daily timer that runs the purge at
`MAINTENANCE_PURGE_HOUR:MAINTENANCE_PURGE_MINUTE` (server-local, default 02:00).
Records still referenced by other records are kept, so a blocked record is simply
retried on the next run.
Set `MAINTENANCE_PURGE_ENABLED=false` to disable the timer when an external
scheduler runs `scripts/purge.ts` / `pnpm purge` instead.

The job drains expired candidates in bounded batches (the
`DEFAULT_PURGE_BATCH_SIZE` constant, 500 rows) so a large first-run backlog cannot
spike memory or hold long locks. It is safe to re-run: deleting already-removed
rows is a no-op.

`pnpm purge` connects through the API's own Prisma client and the derived
`DATABASE_URL`, so it needs no PostgreSQL client tools.

`docker/compose.dev.yaml` sets `MAINTENANCE_PURGE_ENABLED=false`, so the timer
cannot be observed on the development stack; watch one scheduled run on the
deployment stack instead.

## Scheduling the backup (launch-blocking)

The purge schedules itself; the **backup must not**. Two schedulers are
supported and either one satisfies this gate — choose one:

- the in-stack `backup` service ([above](#the-in-stack-scheduler-optional)),
  which keeps dumping while the API is down but not while Docker itself is;
- a host schedule for `pnpm docker:backup` (cron / Task Scheduler), which
  survives a stopped stack and needs Node and pnpm on the host.

Schedule one of them once per day, off-peak. Running both is a misconfiguration:
two writers, two prunes, one directory.

Windows Task Scheduler does not inherit the interactive `PATH`, and `pnpm.ps1` is
blocked by the default execution policy, so call `node` with an absolute path
(`(Get-Command node).Source`) and run the task as the account that runs Docker —
the engine is only reachable from that session.

```powershell
$repo = '<repo-root>'                                  # repository root, not apps\api
$action = New-ScheduledTaskAction -Execute (Get-Command node).Source `
  -Argument 'scripts\docker-backup.ts' -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -Daily -At 02:00
Register-ScheduledTask -TaskName 'Custotal daily backup' -Action $action -Trigger $trigger
```

```bash
# cron — every day at 02:00
0 2 * * * cd <install-dir> && pnpm docker:backup
```

If you prefer one external scheduler for both, `pnpm maintenance` still chains
backup + purge — but it uses the host-`pg_dump` path (`pnpm backup`), so it
requires `pg_dump` on `PATH` and is intended for a database outside this Compose
stack. When using it, set `MAINTENANCE_PURGE_ENABLED=false` so the purge is not
also run in-process.

### Verifying the schedule

Registering the task is not evidence that it works. Run both checks after the
first two scheduled runs and paste the results into the sign-off table.

**1. It runs, day after day.** One new `custotal-<timestamp>.dump` per run, with
the task's own start time in the name — in `BACKUP_DIR` (default `./backups`):

```powershell
Get-ChildItem backups\custotal-*.dump | Sort-Object LastWriteTime -Descending |
  Select-Object Name, Length, LastWriteTime
```

```bash
ls -lt backups/custotal-*.dump | head
```

A missing day means the task did not run. Check the task's last result
(`Get-ScheduledTaskInfo 'Custotal daily backup'`, or cron mail / `journalctl`),
and confirm Docker was running under the same account at that time — a backup that
silently fails because the daemon is down is the failure this check exists for.

**2. It prunes at the window.** Retention is keyed on each file's modification
time, so the 30-day window can be proven in seconds instead of waited out: place a
decoy dump in `BACKUP_DIR`, age it past `BACKUP_RETENTION_DAYS`, run the backup
once, and confirm the decoy is removed while younger dumps survive.

```powershell
New-Item -ItemType File -Path backups\custotal-2000-01-01T00-00-00-000Z.dump -Force | Out-Null
(Get-Item backups\custotal-2000-01-01T00-00-00-000Z.dump).LastWriteTime = (Get-Date).AddDays(-31)
pnpm docker:backup
```

```bash
touch -d '31 days ago' backups/custotal-2000-01-01T00-00-00-000Z.dump   # GNU coreutils
pnpm docker:backup
```

Expected output: `[docker:backup] created …` followed by
`[docker:backup] pruned custotal-2000-01-01T00-00-00-000Z.dump`. A fresh dump is
always kept, and only `custotal-*.dump` files are ever deleted — anything else in
`BACKUP_DIR` is left alone. `BACKUP_RETENTION_DAYS` is the single knob (default
30); `apps/api/scripts/backup.ts` honours the same variable for a database outside
this Compose stack.

## Sign-off (launch gate)

The restore test above must be executed and recorded before the deployment is
considered ready. Complete every row against the environment you intend to run, and
record the date, the operator and the evidence.

| #   | Check                                                          | Done | Date | Operator | Result |
| --- | -------------------------------------------------------------- | ---- | ---- | -------- | ------ |
| 1   | Backup produces a dump on demand                               | [ ]  |      |          |        |
| 2   | Restore executed against a scratch database                    | [ ]  |      |          |        |
| 3   | Row counts and spot-checked record match the source            | [ ]  |      |          |        |
| 4   | Dumps accumulate and prune at `BACKUP_RETENTION_DAYS`          | [ ]  |      |          |        |
| 5   | Runbook updated with any deviation found during the test       | [ ]  |      |          |        |
| 6   | Daily backup registered and observed producing dumps           | [ ]  |      |          |        |
| 7   | In-process purge exercised (`MAINTENANCE_PURGE_HOUR`:`MINUTE`) | [ ]  |      |          |        |
| 8   | Restore repeated on staging by the operator                    | [ ]  |      |          |        |

Do not close the gate on a rehearsal alone: only a restore executed against the
target environment (row 8) satisfies the requirement. A drill is "recorded" only
once its row is in [docs/restore-drill-log.md](../../../docs/restore-drill-log.md);
that file, not this checklist, is the quarterly evidence.
