# Self-hosting Custotal

This guide covers configuring and running Custotal in production. Custotal is single-tenant and
self-hosted: you run one backend process and serve the built frontend, backed by your own PostgreSQL
database.

> **Single-instance constraint:** the current backend assumes exactly one process (in-memory rate
> limiting and an in-process purge timer). See
> [operations notes](../apps/api/docs/operations-notes.md) before scaling out.

## Prerequisites

- **Docker with Compose v2.24 or newer** — required in every setup, because PostgreSQL is part of it.
- For a from-source install: Node `^24.19.0` and pnpm `^11.21.0`.
- For production email delivery: an SMTP server for invitations and password resets.
- A reverse proxy (nginx, Caddy, …) that terminates TLS and serves the SPA and API from one origin.

PostgreSQL `18+` is mandatory — the schema uses the built-in `uuidv7()` default — but it is always the
pinned `postgres:18-alpine` image, never a host package to install or a server to provision:

- **Docker path** — the `db` service of `docker/compose.yaml` runs it on the internal Compose network.
- **From source** — `pnpm docker:db:up` runs the same image and publishes it on `POSTGRES_PORT`
  (default 5432), so the host API process reaches it exactly as if it were local.

A database outside the stack is still supported through `DATABASE_URL_OVERRIDE` (managed Postgres, a
sidecar, `?sslmode=require`); in that case `db` is simply unused. The `pnpm docker:*` wrappers are
optional convenience — each is a thin wrapper around
`docker compose -f docker/compose.yaml --env-file .env.docker <command>`, so the Docker path works
without Node and pnpm.

## Docker

Multi-stage images for the API and the SPA, plus a Compose stack that wires them to PostgreSQL 18,
are the fastest supported way to self-host Custotal. Docker with Compose v2.24 or newer is the only
prerequisite.

```bash
cp .env.docker.example .env.docker    # set POSTGRES_PASSWORD at minimum
pnpm docker:up                        # builds both images and starts the stack
```

Without Node and pnpm, that second line is
`docker compose -f docker/compose.yaml --env-file .env.docker up -d --build` — the compose file is
not at the repository root, so `-f` is required in addition to the env file.

`.env.docker` is the single environment file the stack reads — database credentials, public origin,
image tag, and the application settings (SMTP, locale, retention). The root `package.json` `docker:*`
scripts pass both flags for you; a raw `docker compose` call still needs them. See
[Configuration](#configuration).

The workspace is then served from <http://localhost:8080>; PostgreSQL and the API stay on the
internal Compose network. Compose starts four services:

| Service   | Role                                                                 |
| --------- | -------------------------------------------------------------------- |
| `db`      | PostgreSQL 18 with the data directory on a named volume.             |
| `migrate` | One-shot `prisma migrate deploy` from the API `tools` image (below). |
| `api`     | Express API on port 4000, non-root, with a `/health` database probe. |
| `web`     | nginx serving the SPA and proxying `/api` and `/health` to the API.  |

### Configuration

One file configures the whole stack: **`.env.docker`** at the repository root, created from
`.env.docker.example`. It holds both halves of the configuration:

- the values Compose substitutes — database credentials, published ports, image tag, registry, and
  the public origin (`APP_PUBLIC_URL`, `CORS_ORIGINS`, `COOKIE_SECURE`, `INSTANCE_HOSTNAME`); and
- the application settings injected into the `api` container — SMTP, tenant locale, backup
  retention, purge schedule.

Because Compose reads that one file twice (for `$…` substitution and as the API's `env_file`), a value
can no longer be set in one place and silently read from another. Precedence for the API container is
built-in defaults (`apps/api/src/config.ts`) → `.env.docker` → the Compose `environment`
blocks, which own `NODE_ENV`, `PORT`, `DATABASE_URL`, `TRUST_PROXY`, and `INSTANCE_ENVIRONMENT`. Any
key the file omits keeps its built-in default.

Every `docker compose` command needs `--env-file .env.docker`, because Compose only auto-loads a file
named `.env`. The root `package.json` wraps the recurring commands so the flag is never typed by hand,
and they behave the same in PowerShell, `cmd.exe`, bash and CI:

- `pnpm docker:build`, `pnpm docker:up`, `pnpm docker:down` — build, start/rebuild, stop.
- `pnpm docker:ps`, `pnpm docker:logs` — status and follow logs.
- `pnpm docker:pull` — fetch the pinned images for an upgrade.
- `pnpm docker:migrate` — run the one-shot migration job manually.
- `pnpm docker:parity` — the production images with developer defaults (published ports, no secure
  cookie), for inspecting the real containers.
- `pnpm docker:dev` — the containerized hot-reload stack for working on the code.

Commands without a wrapper (backups, `exec`, the first administrator) still pass both flags:

```bash
docker compose -f docker/compose.yaml --env-file .env.docker ps
```

To drop the flag entirely for a shell session — not portable to `cmd.exe` or CI — export it:

```bash
export COMPOSE_ENV_FILES=.env.docker    # PowerShell: $env:COMPOSE_ENV_FILES = '.env.docker'
```

> **The Docker stack deliberately does not read the workspace-root `.env`.** That file belongs to
> development: it points at a localhost database and carries development origins and identity
> (`NODE_ENV=development`, `INSTANCE_ENVIRONMENT=development`,
> `APP_PUBLIC_URL=http://localhost:5173`). Reading it in a deployment would silently blend a
> development environment — and its credentials — into production. The two files are never merged:
> `.env` is for `pnpm dev` / `pnpm docker:dev`, `.env.docker` is for the deployment stack.
>
> **`DATABASE_URL` is derived, not written.** The stack composes it from `POSTGRES_USER`,
> `POSTGRES_PASSWORD` and `POSTGRES_DB`, so the credentials handed to the database container and the
> URL the API dials cannot drift. A `DATABASE_URL` written in `.env.docker` is therefore _ignored_
> (the Compose `environment` block wins over `env_file`); `pnpm check:env` reports it. To use a
> database this stack does not manage — managed PostgreSQL, a sidecar, `?sslmode=require` — set
> `DATABASE_URL_OVERRIDE` instead:
>
> ```dotenv
> DATABASE_URL_OVERRIDE=postgresql://user:pass@db.example.com:5432/custotal?sslmode=require
> ```

`COOKIE_SECURE` must be `true` once TLS terminates in front of `web`, and `APP_PUBLIC_URL` /
`CORS_ORIGINS` must be the exact public origin — invite/reset links and the CSRF origin check depend
on them. Set `CUSTOTAL_TAG` to a released version to pull prebuilt images from the GitHub Container
Registry instead of building locally. Keep the `v` (`CUSTOTAL_TAG=v1.0.0`): the pipeline tags images
with the release ref as-is. Only released tags are published — there is no `latest` — so an upgrade
is always an explicit version bump in `.env.docker` followed by `pnpm docker:pull`.

### Package registry mirror

Both images download their npm/pnpm packages during `docker build` from the registry named by the
`NPM_REGISTRY` build argument. It defaults to the official `https://registry.npmjs.org/`, so builds
behave exactly as before when it is omitted. When npmjs.org is slow or unreachable, point it at a
mirror (used for Corepack fetching pnpm and for every `pnpm install`):

```bash
docker build -f apps/api/Dockerfile \
  --build-arg NPM_REGISTRY=your-mirror-registry \
  -t custotal-backend .
```

The Compose stack forwards the same value to both images, so set it once in `.env.docker`;
`pnpm docker:build` and `pnpm docker:up` both pick it up:

```dotenv
NPM_REGISTRY=your-mirror-registry
```

The argument only governs the npm registry; Prisma's database engines are fetched from Prisma's own
binary host, not npm.

### First administrator

There is no registration flow, so provision the first administrator once the stack is up:

```bash
docker compose -f docker/compose.yaml --env-file .env.docker exec \
  -e ADMIN_EMAIL=you@example.com api \
  node scripts/create-admin.ts
```

The script prints a temporary password when `ADMIN_PASSWORD` is omitted, and the account must rotate
it at first sign-in.

### Migrations

The `migrate` service applies pending migrations before `api` starts, which waits for it to exit
successfully (`service_completed_successfully`). Keeping migrations out of the API container makes
start-up deterministic and avoids races. To run them manually:

```bash
pnpm docker:migrate
```

The API Dockerfile builds two targets and Compose uses both:

| Image                          | Target    | Role                                                                                                      |
| ------------------------------ | --------- | --------------------------------------------------------------------------------------------------------- |
| `custotal-backend:<tag>`       | `runtime` | The API. Production dependencies only: no Prisma CLI, no TypeScript/Vitest/ESLint, no frontend toolchain. |
| `custotal-backend:<tag>-tools` | `tools`   | The `migrate` job (and any CLI work). Adds the Prisma CLI and the engines `prisma migrate deploy` uses.   |

Only the `runtime` image runs continuously, so only it is size-optimised; `tools` is pulled, used for a
few seconds per upgrade, and can be dropped again with `docker image rm custotal-backend:<tag>-tools`.
Released versions publish every image under the same tag — `custotal-backend:v1.0.0`,
`custotal-backend:v1.0.0-tools` and `custotal-frontend:v1.0.0` — so one `CUSTOTAL_TAG` pins the whole
stack. Shorter aliases (`1.0.0`, `1.0`) are published too, but prefer the full release tag. There is
deliberately no `latest`: the `-tools` variant is derived as `${CUSTOTAL_TAG}-tools`, so a floating
tag could never resolve the `migrate` job's image.

Because the API image ships no Prisma CLI, `RUN_MIGRATIONS=true` works on the `tools` image only: the
API entrypoint detects the missing CLI, says so, and exits instead of serving an unmigrated database.
To still fold migrations into API start-up — a single-container install — run the API from that image
by pointing the `api` service at it in a Compose override (`services.api.build.target: tools`
plus the matching `-tools` image), then set `RUN_MIGRATIONS=true` in `.env.docker`.

### TLS

`web` serves plain HTTP on port 8080 and is meant to sit behind a TLS-terminating reverse proxy or
load balancer. Forward the original `Host`, `X-Forwarded-For`, and `X-Forwarded-Proto` headers and
keep `TRUST_PROXY` set (the Compose default is `1`) so `req.ip` — and therefore rate limiting —
resolves to the real client.

### Backups

The backend image does not ship `pg_dump`, so run backups against the database container and keep
the dump on the host. The wrapper script does this end to end (dump inside `db`, copy the file out,
prune dumps older than `BACKUP_RETENTION_DAYS`) and works from any shell — including PowerShell:

```bash
pnpm docker:backup
```

It reads `.env.docker` for the Compose environment, writes to `backups/` (override with `BACKUP_DIR`)
as `custotal-<timestamp>.dump`, and applies the retention window (override with `BACKUP_RETENTION_DAYS`).
Schedule it from cron / Task Scheduler, then follow the
[restore procedure](../apps/api/docs/restore-procedure.md) to verify a restore.

To do it by hand on a POSIX shell instead:

```bash
docker compose -f docker/compose.yaml --env-file .env.docker exec -T db pg_dump \
  -U custotal -d custotal --format=custom --no-owner \
  > backups/custotal-$(date +%F).dump
```

### Upgrades

```bash
pnpm docker:pull    # or: git pull && pnpm docker:build
pnpm docker:up      # the migrate service applies new migrations first
```

### Constraints and image verification

The backend is deliberately single-instance: rate limiting is in-process and the purge scheduler is
an in-process timer, so do not scale `api` beyond one replica. Released images are published with
an SBOM and a provenance attestation (inspect them with `docker buildx imagetools inspect`); scan a
pinned tag with your preferred scanner and refresh it as part of routine patching.

## Build and migrate

```bash
pnpm install --frozen-lockfile

# Frontend production bundle → apps/web/dist
pnpm build

# API: configure the workspace-root .env first (see below), then:
pnpm --filter @custotal/api db:migrate:deploy
```

## Configuration

For a from-source install, every setting lives in one `.env` at the workspace root (see
`.env.example` for the annotated master list) — the API, the Prisma CLI, the operator scripts and
Vite all read it, and only `VITE_`-prefixed keys reach the browser. The Docker stack configures the
same settings through its separate single `.env.docker` file (see above). The variables that most
affect a production deployment:

| Variable                              | Notes                                                                                           |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `NODE_ENV`                            | Set to `production`.                                                                            |
| `PORT`                                | Backend listen port (default `4000`).                                                           |
| `DATABASE_URL`                        | PostgreSQL connection string.                                                                   |
| `COOKIE_SECURE`                       | Must be `true` behind HTTPS (it defaults to `true` in production).                              |
| `COOKIE_SAMESITE`                     | Keep `lax`; the CSRF origin check relies on it and `CORS_ORIGINS`.                              |
| `CORS_ORIGINS`                        | Exact frontend origin(s). Required for cross-origin deployments and used by the CSRF check.     |
| `TRUST_PROXY`                         | Set when behind a reverse proxy/LB so `req.ip` (and rate limiting) resolves to the real client. |
| `APP_PUBLIC_URL`                      | Public frontend origin used to build invite/reset links.                                        |
| `SMTP_*`                              | Mail delivery. Left empty, the mailer logs instead of sending (development only).               |
| `TENANT_TIMEZONE`                     | IANA name used for date-only semantics and "overdue" calculation (default `UTC`).               |
| `BACKUP_DIR`, `BACKUP_RETENTION_DAYS` | Backup destination and retention (defaults `./backups`, `30`).                                  |
| `MAINTENANCE_PURGE_*`                 | In-process purge schedule (default 02:00 server-local).                                         |

The backend logs a set of **production configuration warnings** at startup for unsafe combinations
(`COOKIE_SECURE=false`, localhost `APP_PUBLIC_URL`, empty `CORS_ORIGINS`, unset `TRUST_PROXY`).

Frontend build-time variables (`VITE_*` in the root `.env`, or your CI environment):

| Variable                | Notes                                                                   |
| ----------------------- | ----------------------------------------------------------------------- |
| `VITE_API_BASE_URL`     | Leave empty for a same-origin deployment (recommended).                 |
| `VITE_ENABLE_MOCKS`     | Must **not** be `true` in production. Never set it for deployed builds. |
| `VITE_DEFAULT_CURRENCY` | ISO 4217 default currency (falls back to `USD`).                        |

Frontend variables are baked in at build time, so changing one requires a rebuild.

## First administrator

There is no registration flow and user creation is admin-guarded, so a freshly migrated database has
no way to sign in. Provision the first administrator with:

```bash
ADMIN_EMAIL=you@example.com pnpm --filter @custotal/api db:create-admin
```

The script is idempotent and enforces a single-administrator policy. If `ADMIN_PASSWORD` is omitted it
generates a temporary password (printed once) and forces a rotation at first sign-in.

## Serving the SPA

Serve `apps/web/dist` as static files and reverse-proxy `/api` and `/health` to the backend
process. Keep the SPA and API on **one origin** so the `ct_session` cookie flows without CORS or
`SameSite` edge cases. If you must split origins, set `VITE_API_BASE_URL` and add the API origin to
`CORS_ORIGINS`.

## Backups

The backend image deliberately does not ship `pg_dump`, so the dump is produced **inside** the `db`
container and copied out. `pnpm docker:backup` wraps both steps and prunes dumps older than
`BACKUP_RETENTION_DAYS`:

```bash
# cron — every day at 02:00 (Node is needed only for the wrapper script)
0 2 * * * cd /srv/custotal && pnpm docker:backup
```

```powershell
# Windows Task Scheduler — daily
pnpm docker:backup
```

Without Node and pnpm, the same two steps are plain Compose calls:

```bash
docker compose -f docker/compose.yaml --env-file .env.docker exec -T db \
  sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --file=/tmp/backup.dump'
docker compose -f docker/compose.yaml --env-file .env.docker cp db:/tmp/backup.dump ./backups/
```

Schedule it externally so it keeps running when the app is down. Dumps accumulate in `BACKUP_DIR`
(default `./backups`) and files older than `BACKUP_RETENTION_DAYS` are pruned. The runbook carries a
Task Scheduler registration snippet and the checks that prove the task runs and prunes
([Scheduling the backup](../apps/api/docs/restore-procedure.md#scheduling-the-backup-launch-blocking)),
plus a
[restore test record](../apps/api/docs/restore-procedure.md#restore-test-record-2026-12-03) of the
executed rehearsal — the staging restore in that table is still outstanding before you go live.

Soft-deleted records are purged after 30 days. The backend schedules this in-process; to use an
external scheduler instead, set `MAINTENANCE_PURGE_ENABLED=false` and run `pnpm purge` on a timer.

## Upgrades

1. Back up the database.
2. Pull the new revision and `pnpm install --frozen-lockfile`.
3. `pnpm --filter @custotal/api db:migrate:deploy`.
4. `pnpm build`, then restart the backend and refresh the served SPA.

The backend drains in-flight requests on `SIGTERM` within a 10-second grace window.

## Observability

Structured pino logs go to stdout with request-id correlation. Ship them to your log store and set a
retention window (30 days is the product requirement). Forward `level >= 50` events to an error
tracker. Do not index PII — recipient email addresses are withheld from production logs by design.

## Production checklist

- [ ] `NODE_ENV=production`, `COOKIE_SECURE=true`, TLS terminated at the proxy.
- [ ] `CORS_ORIGINS` and `TRUST_PROXY` set correctly for your topology.
- [ ] SMTP configured and a password-reset email verified end to end.
- [ ] First administrator created and its temporary password rotated.
- [ ] Daily backup scheduled and observed producing dumps; restore test executed and recorded (see the
      [restore test record](../apps/api/docs/restore-procedure.md#restore-test-record-2026-12-03) — its
      staging rows are still open).
- [ ] Log shipping and 30-day retention configured; error tracker wired up.
- [ ] `pnpm audit` clean; CodeQL and Dependabot alerts reviewed.
- [ ] `VITE_ENABLE_MOCKS` unset in the production frontend build.
- [ ] (Docker) images pinned to a released tag — never `latest` — and scanned; `db-data` and
      `backups` volumes persisted outside the containers.
