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

Schedule it externally so it keeps running when the app is down. Task
registration and the proof that the task actually runs are in
[Scheduling the backup](#scheduling-the-backup-launch-blocking).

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
documented at least once before launch. Restore into a **scratch database** —
never over the live one — and compare every table plus one record's content;
matching counts alone do not prove a faithful restore.

Save this query as `restore-check.sql` on the host (any directory, e.g. `temp/`,
which is git-ignored). It counts every base table in the `public` schema, so a
table added later is covered without editing the query:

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
when the application is down. Schedule `pnpm docker:backup` once per day, off-peak.

Windows Task Scheduler does not inherit the interactive `PATH`, and `pnpm.ps1` is
blocked by the default execution policy, so call `node` with an absolute path
(`(Get-Command node).Source`) and run the task as the account that runs Docker —
the engine is only reachable from that session.

```powershell
$repo = 'C:\custotal'                                  # repository root, not apps\api
$action = New-ScheduledTaskAction -Execute 'C:\Program Files\nodejs\node.exe' `
  -Argument 'scripts\docker-backup.ts' -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -Daily -At 02:00
Register-ScheduledTask -TaskName 'Custotal daily backup' -Action $action -Trigger $trigger
```

```bash
# cron — every day at 02:00
0 2 * * * cd /srv/custotal && pnpm docker:backup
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

## Restore test record (2026-12-03)

Rehearsal of the procedure above on the local development stack (`custotal-dev`,
PostgreSQL 18 container, synthetic end-to-end test data). The live database was
never replaced: the dump was restored into a scratch database that was dropped
afterwards. This is **not** the staging sign-off — see the open rows below.

| Step               | Evidence                                                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Backup             | `backups/custotal-2026-12-03T14-06-46-127Z.dump`, 45 613 bytes, produced by `COMPOSE_PROJECT_NAME=custotal-dev pnpm docker:backup`                                                                                                               |
| Restore            | `custotal_restore_check` created, dump restored with `pg_restore --no-owner`, no errors                                                                                                                                                          |
| Row counts         | all 13 tables identical: `Account` 1, `Contact` 1, `ContactAccountLink` 1, `ImportMappingTemplate` 0, `Interaction` 3, `Opportunity` 2, `PasswordResetToken` 0, `Session` 2, `Stage` 6, `StageHistory` 6, `Task` 1, `TaskCompletion` 1, `User` 1 |
| Content spot-check | one `Contact` (id, names, email, status, `updatedAt`) and three `Interaction` rows (id, type, `dateTime`, summary) identical in both databases                                                                                                   |
| Retention          | 31-day-old decoy `custotal-*.dump` pruned; 15-day-old decoy kept; 60-day-old non-dump file kept; new dump created in the same run                                                                                                                |
| Cleanup            | `custotal_restore_check` dropped; `/tmp/restore.dump` and the staged query removed                                                                                                                                                               |
| Re-run as written  | the procedure above, with the published query file and the second dump `custotal-2026-12-03T14-07-39-017Z.dump`, produced the same 13/13 match                                                                                                   |

Deviations found, fixed in this revision:

- `pnpm docker:backup` only knows the deployment project, so the dev rehearsal
  needed `COMPOSE_PROJECT_NAME=custotal-dev` (now documented under
  [Which stack does it target?](#which-stack-does-it-target)).
- The test procedure compared a single table and was bash-only; it now compares
  every table and has PowerShell equivalents.
- Retention was an instruction to "confirm"; it now has a check that completes in
  one backup run.

Deviation not fixed:

- The in-process purge cannot be verified on this stack —
  `docker/compose.dev.yaml` sets `MAINTENANCE_PURGE_ENABLED=false`. Observe one
  scheduled run on the deployment stack instead.

## Sign-off (launch gate)

The FR-CC-04 acceptance criterion requires the restore test above to be executed
and recorded before launch. Rows 1–5 record what has actually been proven on the
development stack; rows 6–8 block launch until the operator completes them against
the deployment stack.

| #   | Check                                                          | Done | Date       | Operator            | Result                                                                                                                |
| --- | -------------------------------------------------------------- | ---- | ---------- | ------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1   | Backup produces a dump on demand                               | [x]  | 2026-12-03 | AI agent, rehearsal | 45 613-byte dump written to `backups/`                                                                                |
| 2   | Restore executed against a scratch database                    | [x]  | 2026-12-03 | AI agent, rehearsal | `custotal_restore_check`, no `pg_restore` errors, live database untouched                                             |
| 3   | Row counts and spot-checked record match the source            | [x]  | 2026-12-03 | AI agent, rehearsal | 13/13 tables identical; one contact and three interactions identical                                                  |
| 4   | Dumps accumulate and prune at `BACKUP_RETENTION_DAYS`          | [x]  | 2026-12-03 | AI agent, rehearsal | 31-day decoy pruned, 15-day decoy kept, non-dump file kept, new dump created                                          |
| 5   | Runbook updated with the deviations found during the test      | [x]  | 2026-12-03 | AI agent, rehearsal | see _Deviations_ above                                                                                                |
| 6   | Daily backup registered and observed producing dumps           | [ ]  |            |                     | open — register the task and record two consecutive dated dumps per [Verifying the schedule](#verifying-the-schedule) |
| 7   | In-process purge exercised (`MAINTENANCE_PURGE_HOUR`:`MINUTE`) | [ ]  |            |                     | open — disabled in the dev stack; observe one scheduled run on the deployment stack                                   |
| 8   | Restore repeated on staging by the operator                    | [ ]  |            |                     | open — launch-blocking: repeat the test procedure and record the date, operator and result                            |

Rows 1–5 are a rehearsal of the procedure; only row 8 satisfies the staging
requirement.
