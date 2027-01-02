# Custotal

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://www.apache.org/licenses/LICENSE-2.0)
[![Latest release](https://img.shields.io/github/v/release/orbivort/custotal?sort=semver&display_name=tag&style=flat-square)](https://github.com/orbivort/custotal/releases/latest)
[![CI](https://github.com/orbivort/custotal/actions/workflows/ci.yml/badge.svg)](https://github.com/orbivort/custotal/actions/workflows/ci.yml)

**The chain-of-custody CRM: a self-hosted sales CRM that can prove what happened to a client's file —
who changed what, and when — and hands the whole workspace back in a form you can restore without the
vendor.**

Every change is recorded. Every customer record can leave. Nothing is held back.

Custotal is built for firms where the client list is the asset and the client's file is the duty: law,
M&A and transaction advisory, executive search, accountancy and tax, and similar practices with 3 to 15
sellers, running on your own infrastructure with an internal or fractional IT provider.

The latest restore drill is in the [log](docs/restore-drill-log.md) — date, dump hash, result — and
`pnpm run doctor` names the fix for every finding before go-live. Or
[try the audit trail](https://demo.custotal.orbivort.com) — no account, no backend, no real data.

The working surface is deliberately ordinary: contacts, accounts, one pipeline of deals, interactions
on a shared timeline, tasks, reports, search, users and stages, CSV import, the audit trail and the
custody export.

It is deliberately a small product. If you need campaigns, a service desk, quoting/CPQ, custom
objects, a large integration catalogue or a native mobile app, a different category of CRM will serve
you better — the [fit check](#fit-check) says so before you spend time on a trial.

## Key differentiators: custody, not just hosting

Three questions decide a CRM purchase in a confidential practice. Features are table stakes; these
are the sale.

| Question                                           | Custotal's answer                                                                                                                                                                      |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What happened to a record, and who did it?         | Every domain write, sign-in and admin action appends an entry — actor, time, client address, record, before/after. The entry commits with the change it describes, or neither commits. |
| Can we restore the dataset without the vendor?     | The workspace leaves as one ZIP — JSON (restore format), CSV (human format) and a SHA-256 manifest — and a test suite rebuilds the database from that archive alone.                   |
| What can the vendor not do to our data, by design? | No telemetry, plugin runtime, marketplace, multi-tenancy, per-seat edition, or third party in the request path.                                                                        |

Self-hosting says where the data sits; custody says what you can prove about it. Most self-hostable
CRMs answer the hosting question. We have not found one that publishes a restore proof — many export
records, none publish an archive rebuilt from nothing and compared row for row.

Custody here is precise: the record is append-only and attributable, and not yet hash-chained, so the
sequence is not offered as tamper-evident. [Limits stated plainly](#limits-stated-plainly) states
exactly what the owning database role can still do.

## How it compares

The market is saturated on breadth and largely empty on provability. This compares categories, not
vendors — the categories are stable, the vendors are not.

| Category                              | Optimised for                                  | The trade-off that follows                                                   | Where Custotal differs                       |
| ------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------- |
| **Modern open-source CRM**            | Velocity, custom objects, AI workflows         | Audit and enterprise controls commonly sit in a commercial tier              | Audit in the core, one edition, no paid tier |
| **Pragmatic self-hosted CRM**         | Breadth through no-code configuration          | Breadth becomes configuration debt; audit is an add-on or absent             | A fixed surface; every change recorded       |
| **Enterprise-suite replacement**      | Module depth and parity with a large incumbent | You become the administrator of a large platform                             | A surface one operator can read end to end   |
| **CRM framework / low-code platform** | Build anything; assemble your own compliance   | A framework is a project, and configured sovereignty is unproven sovereignty | Provenance built in and tested               |
| **SaaS CRM**                          | Zero operations, large integration catalogues  | The client list sits in a vendor's multi-tenant database                     | One workspace, one database, no third party  |

## Where the return comes from

This is supporting proof, not the claim. Custotal publishes no savings percentage; the number depends
on the stack you are replacing and on the hours your IT provider already bills. The four levers are
concrete and easy to model against your current renewal, admin effort and audit-preparation time.

| Lever      | What changes                                                                                                                                        | How it reaches the budget                                                                                |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| License    | Apache-2.0, one edition, no per-seat meter, no feature held back for a paid tier.                                                                   | Spend does not grow with headcount, and there is no upsell event at renewal.                             |
| Operations | One API process, one database, nine published backend dependencies plus the shared contracts package; no queue, cache, plugin runtime or telemetry. | A small server plus your provider's existing hours instead of a platform team and a maintenance backlog. |
| Evidence   | The audit trail and custody archive are product features, not reports assembled after an incident.                                                  | Fewer hours and fewer tools spent answering client audits, insurer requests and due diligence.           |
| Exit       | The archive is proven restorable without the vendor, and the license is perpetual for the version you deploy.                                       | Renewal is a decision, not a lock-in; no exit premium is priced into the relationship.                   |

To build the case, compare against three line items you already carry: seats × renewal price,
provider hours per month, and hours spent assembling evidence for client or insurer audits.

## Fit check

**A good fit when**

- client confidentiality is contractual — NDA, privilege, fiduciary duty — and you must show what
  was done, by whom, and when;
- the client list itself is the firm's asset, and losing control of it is an existential risk;
- you have, or can buy, an operator comfortable with Docker Compose and a database backup;
- 3 to 15 sellers work from one pipeline, with every deal written in the workspace currency, and you
  would rather have a surface your operator can read end to end than a platform to administer.

**Not a fit** if you need campaigns, a service desk, quoting/CPQ, custom objects, a broad integration
catalogue or a native mobile app.

**Known gaps in this release**, stated plainly because a bad-fit evaluation costs both sides time:

| Gap               | Current state                                                                                                                                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Email capture     | Correspondence is logged by hand. This is the largest adoption gap.                                                                                                                                                                                     |
| File attachments  | Engagement letters, term sheets and CVs live outside Custotal; no file store or content hashing.                                                                                                                                                        |
| Custom fields     | The schema is fixed. Vertical presets are the intended answer; they are not shipped yet.                                                                                                                                                                |
| SAML / MFA / SCIM | Password auth with database-backed sessions, plus optional OIDC single sign-on through a Keycloak-compatible provider (confidential client, PKCE, ID-token role mapping). SAML, local MFA, SCIM provisioning and IdP-initiated logout are not included. |
| Automation        | No notifications, personal API tokens or outbound webhooks. The export covers the exit case, not automation.                                                                                                                                            |
| Scope             | One pipeline and one workspace currency, web UI only (no native mobile app).                                                                                                                                                                            |

## Limits stated plainly

- **Append-only, not hash-chained.** Application code cannot update or delete an audit row, and a
  trigger refuses to let it. The owning database role can still disable that trigger or `TRUNCATE`,
  and there is no hash chain or external anchor — so the sequence is not tamper-evident, and this
  README does not claim "tamper-proof".
- **Restore is proven in test, not production.** The round-trip suite proves the archive is
  sufficient; production restore remains the `pg_dump` runbook, and the quarterly drill is the
  evidence that a real backup restores.
- **The export is a restore, not a report.** Session and reset tokens are excluded; password hashes
  are included on purpose. Archives are bounded by 32-bit ZIP limits — larger datasets should use
  `pg_dump`.
- **One currency is a convention, not a constraint.** The supported UI writes the workspace default
  for every deal, but the API accepts a per-deal currency and reports sum minor units without
  conversion. Keep every write in the workspace currency until this is enforced.

## Evidence you can check

- Audit writer and append-only trigger: `apps/api/src/lib/audit.ts` and the migrations in
  `apps/api/prisma/migrations`.
- Restore proof: `apps/api/test/support/custody-restore.ts`; dated results in the
  [restore drill log](docs/restore-drill-log.md).
- Export registry: `apps/api/src/services/custody-export-registry.ts`.
- Preflight: `pnpm run doctor` checks a deployment before go-live.
- Supply chain: every release ships an SBOM, a provenance attestation and a Sigstore signature.

## Operations: setup, deployment and day-to-day use

### At a glance

| Aspect     | Detail                                                                                                                        |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Runtime    | One API process (`:4000`) and the React SPA; PostgreSQL 18 (the schema needs its built-in `uuidv7()`).                        |
| Data       | One database per firm. There is no multi-tenancy, so there is no tenant boundary to misconfigure.                             |
| Stack      | Node 24 · Express 5 · Prisma 7 · PostgreSQL 18 · React 19 · Vite 8 · React Router 8 · Tailwind 4 · TypeScript strict.         |
| Interfaces | Web UI, REST API, `/health` probes.                                                                                           |
| Footprint  | Nine published backend dependencies plus the shared contracts package; no queue, cache, plugin runtime, sidecar or telemetry. |
| Services   | `api`, `web` and a one-shot `migrate` job; `backup` runs under a Compose profile.                                             |

**Requirements:** Node `^24.24.0`, pnpm `^11.29.2`, and Docker with Compose v2.24+. CI runs on Linux.
Never install or start a host PostgreSQL for development — the schema requires the container's
`uuidv7()`.

### Evaluate without a backend

The hosted demo is at <https://demo.custotal.orbivort.com>. It bundles Mock Service Worker and a
seeded workspace, so the interface and its audit trail can be evaluated with no database, Docker or
account; the sign-in form arrives prefilled with a demo administrator. To build the same artifact
locally:

```bash
pnpm install
pnpm build:demo
```

### Deploy with Docker

For this path, Docker is the only prerequisite. The stack runs `db` (database), `api` (server), `web`
(site) and `migrate` (prepares the database, then exits).

**1. Configure.** Copy the template and give `POSTGRES_PASSWORD` a real, URL-safe value (letters,
digits, `.`, `-`, `_`; `CHANGE_ME` is refused). This is the database password, not a sign-in
password.

```bash
cp .env.docker.example .env.docker    # PowerShell: Copy-Item .env.docker.example .env.docker
```

The stack reads `.env.docker` only, never the developer `.env`.

**2. Start.** From the repository root:

```bash
docker compose -f docker/compose.yaml --env-file .env.docker up -d --build
```

The first run takes several minutes; `migrate` showing `exited (0)` is expected. Open
<http://localhost:8083> (`CUSTOTAL_HTTP_PORT`; Docker's fallback is 8080).

**3. Create the first administrator.** There is no sign-up page:

```bash
docker compose -f docker/compose.yaml --env-file .env.docker exec \
  -e ADMIN_EMAIL=you@example.com api \
  node scripts/create-admin.ts
```

The command prints a temporary password once; change it at first sign-in.

**Manage.** Prefix each command with `docker compose -f docker/compose.yaml --env-file .env.docker`:
`up -d` (start), `ps` (status), `logs -f` (follow), `stop` (keep data), `down` (remove containers,
keep data), `down -v` (destroys the database). With Node and pnpm installed, `pnpm docker:up`,
`pnpm docker:ps`, `pnpm docker:logs` and `pnpm docker:down` run the same commands.

**Run a released build.** The stack builds locally by default (`CUSTOTAL_TAG=local`). For an official
release, set both lines in `.env.docker`, then pull and start:

```dotenv
CUSTOTAL_REGISTRY=ghcr.io/orbivort/
CUSTOTAL_TAG=v2.2.0
```

```bash
docker compose -f docker/compose.yaml --env-file .env.docker pull
docker compose -f docker/compose.yaml --env-file .env.docker up -d
```

Keep the `v`: there is no `latest` tag, and an upgrade is a tag change plus these two commands. If
the published images are private, run `docker login ghcr.io` once first.

### Run from source

```bash
git clone https://github.com/orbivort/custotal.git
cd custotal
pnpm install

cp .env.example .env          # PowerShell: Copy-Item .env.example .env

pnpm docker:db:up             # start PostgreSQL 18
pnpm db:generate
pnpm --filter @custotal/api db:migrate:deploy

ADMIN_EMAIL=you@example.com pnpm --filter @custotal/api db:create-admin

pnpm dev                      # web :5173, API :4000
```

Then open <http://localhost:5173> and sign in. Notes:

- On PowerShell, set `$env:ADMIN_EMAIL = 'you@example.com'` before running `create-admin`.
- `create-admin` also reads `.env`. Set `ADMIN_PASSWORD`, or omit it and the script prints a
  temporary credential once and forces a change at first sign-in.
- **`P1000: Authentication failed`** usually means another PostgreSQL owns port 5432. Change
  `POSTGRES_PORT` in `.env` and re-run `pnpm docker:db:up`; keep `DATABASE_URL` commented out, since
  an active value overrides `POSTGRES_*`.
- To use an external database, set `DATABASE_URL` and skip `docker:db:up`.
- Tests use `<POSTGRES_DB>_test`; `TEST_DATABASE_URL` overrides it, and the harness refuses names
  that do not end in `_test`.

### Configuration that must be set

Configuration is environment-variable based and validated at backend startup: `.env` from source,
`.env.docker` for Compose. Only `VITE_*` keys reach the browser, and they are baked in at build time,
so changing one requires a rebuild. A deployment must set:

- `POSTGRES_PASSWORD` — Compose derives `DATABASE_URL` from it.
- `COOKIE_SECURE=true` behind HTTPS.
- `APP_PUBLIC_URL` and `CORS_ORIGINS` on the origin users actually reach.
- `TRUST_PROXY` when a proxy fronts the API, otherwise every client shares one rate-limit bucket.
- `SMTP_*` — without it the mailer sends nothing and logs invite/reset links instead (development
  only).

`VITE_ENABLE_MOCKS` must not be `true` in production. Full reference:
[Self-hosting → Configuration](docs/self-hosting.md#configuration).

### Backups, restore and upgrades

- **Backups.** `pnpm docker:backup:up` starts the backup profile, which writes a verified daily dump
  to `backups/` with 30-day retention. Keep a copy off the machine. See
  [Backups](docs/self-hosting.md#backups).
- **Restore proof.** `pnpm drill:restore --backup` proves a dump restores. Read the
  [restore procedure](apps/api/docs/restore-procedure.md) before relying on backups.
- **Upgrades.** A release is a `CUSTOTAL_TAG` change plus `pull` and `up -d`. Read the
  [upgrade runbook](apps/api/docs/upgrade-procedure.md) first.

### Day-to-day use

| Routine task            | How                                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Sign-in and users       | Email/password; an admin invites new users by email. Roles: admin, manager, rep and readonly, with owner scoping. |
| Load existing data      | Admin CSV import wizard: column mapping, duplicate handling and a dry run.                                        |
| Log client work         | Interactions (email, call, meeting, note) and tasks on one reverse-chronological timeline.                        |
| Move deals              | Kanban pipeline; moves are recorded, probability follows the stage, and an optional loss reason is captured.      |
| Review accountability   | Admin filters the audit trail and exports the selection as CSV or JSON.                                           |
| Hand over a client file | Custody export: one ZIP of the workspace with JSON, CSV, a SHA-256 manifest and checksums.                        |
| Retire records          | Soft delete, purged after the 30-day window with `pnpm purge`.                                                    |
| Watch health            | `/health` probes; `pnpm run doctor` before go-live and after infrastructure changes.                              |

Day-to-day usage is documented in the [user guide](docs/user-guide.md).

**Command reference**

| Task                     | Command                                                                         |
| ------------------------ | ------------------------------------------------------------------------------- |
| Both dev servers         | `pnpm dev`                                                                      |
| Production / demo build  | `pnpm build` · `pnpm build:demo`                                                |
| Migrate / create admin   | `pnpm db:migrate` · `pnpm db:create-admin`                                      |
| Preflight a deployment   | `pnpm run doctor` (`run` is required; pnpm has its own `doctor`)                |
| Back up / schedule dumps | `pnpm docker:backup` · `pnpm docker:backup:up`                                  |
| Prove a dump restores    | `pnpm drill:restore --backup`                                                   |
| Purge soft-deleted rows  | `pnpm purge`                                                                    |
| Docker start/stop/logs   | `pnpm docker:up` · `pnpm docker:down` · `pnpm docker:logs`                      |
| Quality gate             | `pnpm check && pnpm test` (see [CONTRIBUTING.md](CONTRIBUTING.md#quality-gate)) |

## Documentation

- [User guide](docs/user-guide.md) — day-to-day usage.
- [Self-hosting](docs/self-hosting.md) — configuration, deployment, backups, upgrades.
- [Architecture](docs/architecture.md) — middleware order, error envelope, data model, audit limits.
- [API reference](docs/api.md) — REST endpoints and error envelope.
- [Runbooks](apps/api/docs/upgrade-procedure.md) — upgrade and rollback; the
  [restore procedure](apps/api/docs/restore-procedure.md); drills in the
  [quarterly log](docs/restore-drill-log.md).
- [Known limitations](apps/api/docs/operations-notes.md) — deliberate constraints and deferred work.
- [Support](SUPPORT.md) — documentation first, then questions, bug reports and private disclosure.
- [Changelog](CHANGELOG.md)

## Contributing and security

Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md) first. Use
[Conventional Commits](https://www.conventionalcommits.org/) and sign off (`git commit -s`).

The boundaries above are part of the design: a change that adds a queue, plugin runtime, multi-tenant
mode or paid edition will be declined, because it weakens a pillar rather than extending the product.

Do **not** report security issues publicly; follow [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE) is a commitment, not a differentiator: no copyleft duty, no per-seat
meter, no edition that holds a feature back. See [NOTICE](NOTICE) and
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for attribution and the complete bundled-component
inventory; both ship in the images at `/usr/share/licenses/custotal/`. Each release carries an SBOM,
a `mode=max` provenance attestation and a keyless Sigstore signature.
