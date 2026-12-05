# Restore Drill Log

"Backups are scheduled" is a claim. "A restore was executed and produced these
numbers" is evidence. This file is where that evidence lives: one row per drill,
kept in the deployment's copy of the repository, dated, signed and repeatable.

The cadence is **quarterly**, plus one drill before any upgrade whose migrations
are destructive or unknown (see the
[upgrade runbook](../apps/api/docs/upgrade-procedure.md)). A quarterly drill that
fails is an incident, not a maintenance note.

## Running a drill

The drill restores the newest dump into a scratch database, compares every
table's row count and one Contact record against the live database, drops the
scratch database, and prints a ready-to-paste row.

```bash
# 1. Stop the API so the live counts cannot move during the drill.
docker compose -f docker/compose.yaml --env-file .env.docker stop api

# 2. Take a fresh dump and drill exactly that dump.
pnpm drill:restore --backup

# Windows PowerShell: same commands; `pnpm drill:restore --backup` works as-is.

# 3. Start the API again.
pnpm docker:up
```

Requirements and behaviour:

- **Seed synthetic records first** (an account, a contact, an interaction,
  through the UI). A drill against an empty database compares zero rows and
  reports `FAIL` — it proves the schema restored, not the data.
- The drill never touches the application database: it reads it, restores into
  `custotal_restore_check`, and drops that scratch database even when it fails.
- `PASS` means: every table exists on both sides, every row count agrees, and the
  sampled Contact record is byte-identical. Anything else is `FAIL`.
- A failing drill is useful output: it names the table and both counts. Fix the
  cause before recording anything.

Copy the block the script prints — both the human-readable evidence and the
`Log row` line — into the table below. The full output can also be kept with the
deployment records.

## Records

| Quarter | Date       | Operator | Image tag | Dump                                   | SHA-256                                                          | Tables | Result |
| ------- | ---------- | -------- | --------- | -------------------------------------- | ---------------------------------------------------------------- | ------ | ------ |
| 2026-Q4 | 2026-12-05 | pengl    | local     | custotal-2026-12-05T09-38-01-682Z.dump | 54b1a103062913338424391e954db77015a04db52ecf9f9e6383ccde5bfd2b14 | 14     | PASS   |

<!--
Add rows above. Keep the example row until the first real record replaces it,
then delete the example. One row per drill; do not overwrite a FAIL with a later
PASS — the failure is part of the record, and the row after it is the fix.
-->

## What "recorded in-repo" means

The log belongs to the deployment, not to the project: it is filled in the
operator's copy of the repository (or kept beside the deployment records and
committed there). Dumps themselves are git-ignored and never belong in version
control — a hash identifies the artifact without shipping customer data.

Do not record the drill date as the date you wrote the row. Record the date the
drill ran; the script prints it in UTC as `completedAt`.
