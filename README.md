# Custotal

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://www.apache.org/licenses/LICENSE-2.0)
[![Latest release](https://img.shields.io/github/v/release/orbivort/custotal?sort=semver&display_name=tag&style=flat-square)](https://github.com/orbivort/custotal/releases/latest)
[![CI](https://github.com/orbivort/custotal/actions/workflows/ci.yml/badge.svg)](https://github.com/orbivort/custotal/actions/workflows/ci.yml)
[![codecov](https://codecov.io/github/orbivort/custotal/graph/badge.svg)](https://codecov.io/github/orbivort/custotal)

**Your customer data, in your custody.**

Custotal is the Custody CRM: a self-hosted sales CRM for teams whose customer list is a liability, built as one API process over one PostgreSQL database — no queue, no cache, no plugin runtime, no telemetry — so one person can run it and audit what it does.

It is single-tenant by design — not a platform, not a marketing suite, and not a SaaS you sign up for. Your customer list stays in your database, no third party sits in the data path, and capability that would add one (campaigns, a plugin runtime, an app marketplace) is deliberately out of scope.

## Features

- **Customers** — contacts and accounts with role links and audit fields; deleted records stay recoverable for 30 days.
- **Interactions** — emails, calls, meetings, notes and "other" on one reverse-chronological timeline.
- **Pipeline** — kanban deal stages, recorded moves, automatic probability, required close reason, trustworthy forecast.
- **Tasks** — my-tasks and all-tasks views with filters, sorting, completion history and overdue highlighting.
- **Reports** — pipeline-by-stage and win/loss charts with CSV export.
- **Search** — one box, grouped results across contacts, accounts and opportunities.
- **CSV import** — admin wizard with column mapping, duplicate handling and a dry run.
- **Access control** — email/password auth, database-backed sessions, server-side roles (admin / manager / rep), owner-scoped visibility.
- **Audit trail** — every write, sign-in and admin action appends a record written in the same transaction as the change it describes: who, when, from which address, to which record, and the before/after state.
- **Custody export** — downloads the whole workspace as one ZIP: every entity as a JSON file and as a CSV
- **Operations** — `/health` probes, rate limiting, backup and purge scripts, restore runbook.

**Stack:** Node 24 · Express 5 · Prisma 7 · PostgreSQL 18 · pino / React 19 · Vite 8 · React Router 8 · Tailwind CSS 4 / TypeScript strict · Vitest · pnpm workspaces.

## Requirements

- **Node** `^24.19.0` and **pnpm** `^11.21.0`.
- **Docker with Compose v2.24+** — PostgreSQL 18 runs as a container, not on the host (the schema needs 18's built-in `uuidv7()`). CI runs on Linux.

## Quick start

```bash
git clone https://github.com/orbivort/custotal.git
cd custotal
pnpm install

cp .env.example .env          # PowerShell: Copy-Item .env.example .env

pnpm docker:db:up             # start PostgreSQL 18
pnpm db:generate
pnpm --filter @custotal/api db:migrate:deploy

# create the first administrator (there is no registration flow)
ADMIN_EMAIL=you@example.com pnpm --filter @custotal/api db:create-admin

pnpm dev                      # web :5173, API :4000
```

Then open <http://localhost:5173> and sign in.

Notes:

- On PowerShell, set the admin email separately: `$env:ADMIN_EMAIL = 'you@example.com'`, then run the command.
- `create-admin` also reads `.env`. Set `ADMIN_PASSWORD` to choose the password, or omit it and the script prints a generated temporary credential once and forces a change at first sign-in.
- **`P1000: Authentication failed`** usually means another PostgreSQL instance already owns port 5432. If 5432 is occupied, change `POSTGRES_PORT` in `.env` and re-run `pnpm docker:db:up`. Keep `DATABASE_URL` commented out — an active `DATABASE_URL` overrides `POSTGRES_*`.
- To use a database the project does not manage, set `DATABASE_URL` in `.env` and skip `docker:db:up`.
- Integration and e2e tests use a throwaway database named `<POSTGRES_DB>_test`; `TEST_DATABASE_URL` overrides the derivation. The harness refuses names not ending in `_test`.

## Docker

Docker is the only prerequisite — it runs Custotal as a few containers: `db` (the database), `api` (the server), `web` (the site you open) and `migrate` (prepares the database, then stops). Node, pnpm and PostgreSQL are not needed on the host.

**1. Configure.** Copy the settings template and give `POSTGRES_PASSWORD` a real, URL-safe value (letters, digits, `.`, `-`, `_`; the template `CHANGE_ME` is refused). This is the database password, not your sign-in password.

```bash
cp .env.docker.example .env.docker    # PowerShell: Copy-Item .env.docker.example .env.docker
```

The stack reads `.env.docker` only, never the developer `.env`.

**2. Start.** From the repository root:

```bash
docker compose -f docker/compose.yaml --env-file .env.docker up -d --build
```

The first run builds the images and takes several minutes. `migrate` showing `exited (0)` is expected. Open <http://localhost:8083> (`CUSTOTAL_HTTP_PORT`; Docker's fallback is 8080).

**3. Create the first administrator.** There is no sign-up page:

```bash
docker compose -f docker/compose.yaml --env-file .env.docker exec \
  -e ADMIN_EMAIL=you@example.com api \
  node scripts/create-admin.ts
```

The command prints a temporary password once; change it at first sign-in.

**Manage the stack.** Each command below begins with `docker compose -f docker/compose.yaml --env-file .env.docker`; only the ending is shown.

| Task                            | Ending    |
| ------------------------------- | --------- |
| Start or restart                | `up -d`   |
| Status                          | `ps`      |
| Follow logs                     | `logs -f` |
| Stop, keeping data              | `stop`    |
| Remove containers, keeping data | `down`    |
| Erase containers and data       | `down -v` |

`down -v` destroys the database. With Node and pnpm installed, `pnpm docker:up`, `docker:ps`, `docker:logs` and `docker:down` run the same commands.

**Run a released build.** The stack builds locally by default (`CUSTOTAL_TAG=local`). To run an official release, set both lines in `.env.docker`, then pull and start:

```dotenv
CUSTOTAL_REGISTRY=ghcr.io/orbivort/
CUSTOTAL_TAG=v1.0.0
```

```bash
docker compose -f docker/compose.yaml --env-file .env.docker pull
docker compose -f docker/compose.yaml --env-file .env.docker up -d
```

Keep the `v`: there is no `latest` tag, and an upgrade is a tag change plus these two commands. `migrate` applies database changes. Private registry packages may need `docker login ghcr.io` once.

**Back up.** `docker compose -f docker/compose.yaml --env-file .env.docker --profile backup up -d` writes a verified daily dump to `backups/` (30-day retention); keep a copy off the machine. See [Backups](docs/self-hosting.md#backups).

Before going live, complete the required deployment settings in [Configuration](#configuration). Builds, TLS, upgrades and troubleshooting: [`docs/self-hosting.md`](docs/self-hosting.md).

## Configuration

Configuration is environment-variable based and validated at backend startup: `.env` when running from source (copy from `.env.example`), `.env.docker` for the Compose stack (copy from `.env.docker.example`). Only `VITE_*` keys reach the browser, and frontend values are baked in at build time, so changing one requires a rebuild.

A deployment must set:

- `POSTGRES_PASSWORD` — Compose derives `DATABASE_URL` from it.
- `COOKIE_SECURE=true` behind HTTPS.
- `APP_PUBLIC_URL` and `CORS_ORIGINS` on the origin users actually reach.
- `TRUST_PROXY` when a proxy fronts the API, otherwise every client shares one rate-limit bucket.
- `SMTP_*` — without it the mailer sends nothing and writes invite/reset links to the application log (development only).

`VITE_ENABLE_MOCKS` must not be `true` in production. Full annotated reference: [Self-hosting → Configuration](docs/self-hosting.md#configuration).

## Commands

| Task                        | Command                                                            |
| --------------------------- | ------------------------------------------------------------------ |
| Both dev servers            | `pnpm dev`                                                         |
| Production build            | `pnpm build`                                                       |
| Quality gate                | `pnpm check` (see [CONTRIBUTING.md](CONTRIBUTING.md#quality-gate)) |
| All tests                   | `pnpm test`                                                        |
| Apply database migrations   | `pnpm db:migrate`                                                  |
| Create the first admin      | `pnpm db:create-admin`                                             |
| Preflight a deployment      | `pnpm run doctor` (`run` is required; pnpm has its own `doctor`)   |
| Back up the database        | `pnpm docker:backup`                                               |
| Schedule dumps in the stack | `pnpm docker:backup:up` · `logs` · `stop`                          |
| Prove a dump restores       | `pnpm drill:restore --backup`                                      |
| Purge soft-deleted records  | `pnpm purge`                                                       |
| Docker start / stop / logs  | `pnpm docker:up` · `pnpm docker:down` · `pnpm docker:logs`         |

Read the [restore procedure](apps/api/docs/restore-procedure.md) before relying on backups, and the
[upgrade & rollback runbook](apps/api/docs/upgrade-procedure.md) before changing an image tag. Drills
are recorded in the [quarterly drill log](docs/restore-drill-log.md).

## Documentation

- [User guide](docs/user-guide.md) — day-to-day usage for business users.
- [Architecture](docs/architecture.md) — middleware order, error envelope, data model.
- [Self-hosting](docs/self-hosting.md) — configuration, deployment, backups, upgrades.
- [API reference](docs/api.md) — REST endpoints and error envelope.
- [Upgrade & rollback runbook](apps/api/docs/upgrade-procedure.md) — tag-keyed upgrade and rollback.
- [Restore drill log](docs/restore-drill-log.md) — quarterly evidence that a backup restores.
- [Known limitations](apps/api/docs/operations-notes.md) — deliberate constraints and deferred work.
- [Changelog](CHANGELOG.md)

## Contributing and security

Contributions are welcome — read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md) first. CI gate: `pnpm typecheck`, `pnpm lint`, `pnpm lint:css`, `pnpm format:check`, `pnpm test`. Use [Conventional Commits](https://www.conventionalcommits.org/) and sign off commits (`git commit -s`).

Do **not** report security issues publicly; follow [SECURITY.md](SECURITY.md).

## License

The license is part of the position: [Apache License 2.0](LICENSE) carries no copyleft duty, no per-seat meter, and no edition that holds a feature back. See [NOTICE](NOTICE) for the Apache-2.0 attribution notice and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for the complete inventory of bundled third-party software — every component, its exact version, license, copyright holder, and the full text of each applicable license. Both files ship inside the container images at `/usr/share/licenses/custotal/`.
