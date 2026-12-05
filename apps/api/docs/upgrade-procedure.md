# Upgrade & Rollback Runbook

This is the operating procedure for moving a Custotal deployment from one
released image tag to another, and for getting back when the move goes wrong.
It is keyed to **image tags**, because a tag is the only thing that changes in a
Docker upgrade and the only thing a rollback has to restore.

Companion documents:

- [Self-hosting](../../../docs/self-hosting.md) — configuration, images, first run.
- [Backup & restore](restore-procedure.md) — dumps, the restore procedure, the drill.
- [Restore drill log](../../../docs/restore-drill-log.md) — the quarterly record this runbook requires.

> **There is no `latest` tag.** Every released tag resolves one specific build,
> and the `-tools` variant (`v1.1.0-tools`) is derived from the same value. An
> upgrade is therefore always two things: an explicit tag change in
> `.env.docker`, and a start.

## 1. Before you start (the gate)

Do not begin an upgrade until every line is true. The first two take minutes;
the third is the one people skip and regret.

- [ ] **Preflight is clean.** `pnpm run doctor` reports no failures (warnings are
      allowed, but read them). (`pnpm run doctor`, not `pnpm doctor` — pnpm has
      its own `doctor` command.)
- [ ] **A current backup exists, made by you, not by the scheduler.**
      `pnpm docker:backup` and note the file name.
- [ ] **The newest backup has been drilled** since the last schema change, or
      within the current quarter. `pnpm drill:restore --backup` while the API is
      stopped, then paste the printed row into
      [the drill log](../../../docs/restore-drill-log.md).
- [ ] **The target release is verified**: release notes read, image digests
      recorded, and — where the deployment audits supply chain —
      `cosign verify` passes for all three digests
      ([Verifying a published image](../../../docs/self-hosting.md#verifying-a-published-image)).
- [ ] **The current state is written down**: `CUSTOTAL_TAG`, the digest in use,
      the output of `GET /api/health`, and the migration list (section 3).
- [ ] **The rollback path is chosen** from the table in section 4, based on the
      migrations the release introduces. If the release notes do not say, treat
      it as destructive.
- [ ] **A window is agreed.** An additive upgrade is a minute of downtime at the
      `up`; a destructive one may need a restore, which is minutes.

Record the gate in the close-out table at the end of this document.

## 2. The tag contract

| Setting             | Meaning                                                                        |
| ------------------- | ------------------------------------------------------------------------------ |
| `CUSTOTAL_TAG`      | The release, **with** its `v`: `v1.1.0`. `local` builds from source.           |
| `CUSTOTAL_REGISTRY` | Owner-prefixed registry path including the trailing slash: `ghcr.io/<owner>/`. |
| `-tools` suffix     | Derived by Compose for the one-shot `migrate` service; never set it by hand.   |

One value resolves all three images. To pin by digest instead (recommended where
reproducibility is audited), keep the tag in `.env.docker` and add a
`docker/compose.pinned.yaml` override with `image: …@sha256:…` for `migrate`,
`api` and `web` — the pattern is in
[Pulling the published images](../../../docs/self-hosting.md#pulling-the-published-images).

## 3. The upgrade

### 3.1 Capture, then move

```bash
COMPOSE="docker compose -f docker/compose.yaml --env-file .env.docker"

# Current state — paste into the close-out table.
grep '^CUSTOTAL_TAG=' .env.docker
$COMPOSE ps
curl -fsS "$(grep '^APP_PUBLIC_URL=' .env.docker | cut -d= -f2-)/api/health"

# Pre-upgrade backup (never rely on the scheduled one for this).
pnpm docker:backup && ls -t backups/custotal-*.dump | head -1

# The move: one tag, one pull, one start.
sed -i 's/^CUSTOTAL_TAG=.*/CUSTOTAL_TAG=v1.1.0/' .env.docker   # edit the file on Windows
pnpm docker:pull      # all three images for the new tag
pnpm docker:up        # migrate runs first and gates api on success
```

PowerShell equivalent for the two steps that differ:

```powershell
(Get-Content .env.docker) -replace '^CUSTOTAL_TAG=.*', 'CUSTOTAL_TAG=v1.1.0' | Set-Content .env.docker
pnpm docker:pull
pnpm docker:up
```

`pnpm docker:up` uses `--wait`, so its exit status means **serving**, not
containers created. A non-zero exit means the upgrade did not complete — go to
section 4 before doing anything else.

### 3.2 Verify

Do not close the window on `up` returning 0. Check, in order:

```bash
# 1. The migrate gate finished and the API is healthy.
$COMPOSE ps                      # migrate: exited (0); api: healthy; web: running
curl -fsS https://crm.example.com/health          # {"db":"ok"}
curl -fsS https://crm.example.com/api/health      # version matches the new tag

# 2. The schema is at the new revision, and nothing failed.
$COMPOSE run --rm migrate node node_modules/prisma/build/index.js migrate status

# 3. Sign in, open a record, and confirm the Audit trail page still lists it.
```

- The version on the sign-in screen must match `CUSTOTAL_TAG`.
- `migrate status` reports **no pending migrations** and no failed row. A failed
  migration is a rollback, not a retry.
- If SMTP is configured, send one password reset — it remains the only
  end-to-end proof that mail works.
- Read the first API log lines: no `action: "config.warning"` entries.

### 3.3 Close out

- Remove the old `-tools` image when you are confident:
  `docker image rm custotal-backend:<old-tag>-tools`.
- Add one row per release to the ledger in section 5 **at release time**, not
  after an incident.
- Fill in the close-out table (section 6) and keep it with the deployment
  records.

## 4. Rollback

Two rollbacks exist. Choose by what the release did to the schema, not by how the
API is behaving — a failing additive migration still rolls back by tag.

| Situation                                                                                                             | Rollback                                                                                                                                                                                           | Data impact                                                                                    |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Migrations are additive** (new tables, nullable columns, new indexes) and the old image runs against the new schema | **Tag revert.** Set `CUSTOTAL_TAG` back, `pnpm docker:pull`, `pnpm docker:up`. `migrate` is a no-op because the restored `_prisma_migrations` already records those migrations.                    | None: the new rows/columns stay, unused.                                                       |
| **Migrations are destructive or unknown** (dropped/renamed columns, narrowed types, data rewrites)                    | **Restore first, then tag revert.** Stop `api`, restore the pre-upgrade dump ([restore procedure](restore-procedure.md#restore-procedure)), set the old tag, `pnpm docker:pull`, `pnpm docker:up`. | Returns to the pre-upgrade state; writes made after the backup are lost. Record what was lost. |
| **The failure is the image, not the schema** (crash loop, bad config, 502)                                            | Tag revert. No restore.                                                                                                                                                                            | None.                                                                                          |
| **The failure is the database** (corrupt volume, restore target)                                                      | Restore procedure, then tag as usual.                                                                                                                                                              | Per the dump.                                                                                  |

### 4.1 Tag revert (the common case)

```bash
COMPOSE="docker compose -f docker/compose.yaml --env-file .env.docker"

# 1. Stop serving on the bad tag; keep the database.
$COMPOSE stop api web

# 2. Move the tag back. Use the exact previous value recorded in section 3.1.
sed -i 's/^CUSTOTAL_TAG=.*/CUSTOTAL_TAG=v1.0.4/' .env.docker
pnpm docker:pull
pnpm docker:up

# 3. Verify exactly as in 3.2, against the old version.
curl -fsS https://crm.example.com/health
$COMPOSE ps
```

A tag revert does **not** undo migrations. That is exactly why the first row of
the table above requires additive migrations: the old code must run against the
new schema for the rollback to be safe. When the release notes do not establish
that, assume they do not and restore.

### 4.2 Restore-then-revert

```bash
COMPOSE="docker compose -f docker/compose.yaml --env-file .env.docker"

# 1. Stop the API so no connection survives the restore.
$COMPOSE stop api

# 2. Restore the pre-upgrade dump (section 3.1 step 3).
pnpm drill:restore --dump backups/custotal-<pre-upgrade-stamp>.dump   # proves it first
# then follow restore-procedure.md#restore-procedure against the live database

# 3. Start the previous release.
sed -i 's/^CUSTOTAL_TAG=.*/CUSTOTAL_TAG=v1.0.4/' .env.docker
pnpm docker:pull && pnpm docker:up
```

Rehearse the dump with the drill before restoring it over the live database: a
drill that fails is the last warning you get before the restore replaces
production data.

### 4.3 Pinned-by-digest deployments

When `docker/compose.pinned.yaml` carries digests, a rollback edits that file
back to the previous three digests and runs the same `pull` / `up` sequence. The
tag in `.env.docker` is still updated so the next reader sees the intended
release.

## 5. Release ledger

One row per released tag, added by the person who cuts the release. It is the
only place that answers "was that upgrade additive?" without reading the diff
during an incident.

| Tag       | Date       | Migrations introduced                                  | Destructive?       | Rollback path        |
| --------- | ---------- | ------------------------------------------------------ | ------------------ | -------------------- |
| `v1.0.4`  | 2026-12-04 | `20261204090000_initial`                               | no                 | tag revert           |
| _example_ | _date_     | `20270110120000_add_contact_owner`, `…_backfill_owner` | **yes** (backfill) | restore, then revert |

Add the row before the tag is announced, not after. "Destructive" means the
migration drops, renames or rewrites data the previous image still reads.

## 6. Close-out record

Keep one filled copy per upgrade with the deployment records (not in this
public repository).

| #   | Check                                                      | Done | Value / date |
| --- | ---------------------------------------------------------- | ---- | ------------ |
| 1   | Preflight clean (`pnpm run doctor`)                        | [ ]  |              |
| 2   | Pre-upgrade backup taken and named                         | [ ]  |              |
| 3   | Restore drill current (quarter)                            | [ ]  |              |
| 4   | Old tag / digest and `/api/health` recorded                | [ ]  |              |
| 5   | New tag pulled and stack started (`pnpm docker:pull`/`up`) | [ ]  |              |
| 6   | `migrate` exited 0 and `migrate status` clean              | [ ]  |              |
| 7   | Sign-in, version and audit trail verified                  | [ ]  |              |
| 8   | Rollback path from section 4 recorded                      | [ ]  |              |
| 9   | Ledger row added (section 5)                               | [ ]  |              |

## 7. From-source installs

The same gate applies; the mechanics differ:

1. `pnpm run doctor -- --target source`
2. Back up (`pnpm backup`, host `pg_dump` path) and drill it if this install can
   run the drill (`pnpm drill:restore --target source`).
3. `git fetch --tags && git checkout v1.1.0`, `pnpm install --frozen-lockfile`,
   `pnpm --filter @custotal/api db:migrate:deploy`, `pnpm build`, restart the
   backend and refresh the served SPA.
4. Rollback: restore the dump first when the migrations were destructive, then
   `git checkout` the previous tag and rebuild.

The tag remains the anchor: record the `git describe --tags` value you started
from, exactly as the Docker path records `CUSTOTAL_TAG`.
