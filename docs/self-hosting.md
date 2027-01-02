# Self-hosting Custotal

This is the single guide to deploying Custotal: the container images and how to verify them, the
Compose stack, every configuration variable, the first-run steps, and day-two operations. Custotal —
the chain-of-custody CRM — is single-tenant and self-hosted: you run one backend process, serve the
built frontend, and keep the data in your own PostgreSQL database.

Two installation paths are supported and they share one configuration contract:

- **Docker stack (recommended)** — the published images plus `docker/compose.yaml`.
- **From source** — Node and pnpm on the host, PostgreSQL in a container.

> **Single-instance constraint:** the backend assumes exactly one process (in-memory rate limiting and
> an in-process purge timer). Do not scale `api` beyond one replica; scale vertically instead. See
> [known limitations](../apps/api/docs/operations-notes.md).

- [Prerequisites](#prerequisites)
- [Container images](#container-images)
- [Docker](#docker)
- [Build and migrate](#build-and-migrate)
- [Configuration](#configuration)
- [First administrator](#first-administrator)
- [Serving the SPA](#serving-the-spa)
- [Backups](#backups)
- [Upgrades](#upgrades)
- [Observability](#observability)
- [Production checklist](#production-checklist)
- [Troubleshooting](#troubleshooting)

## Prerequisites

- **Docker with Compose v2.24 or newer** — required in every setup, because PostgreSQL is part of it.
- For a from-source install: Node `^24.24.0` and pnpm `^11.29.2`.
- For production email delivery: an SMTP server for invitations and password resets.
- A reverse proxy (nginx, Caddy, …) that terminates TLS and serves the SPA and API from one origin.

PostgreSQL `18+` is mandatory — the schema uses the built-in `uuidv7()` default — but it is always the
pinned `postgres:18-alpine` image, never a host package to install or a server to provision:

- **Docker path** — the `db` service of `docker/compose.yaml` runs it on the internal Compose network.
- **From source** — `pnpm docker:db:up` runs the same image and publishes it on `POSTGRES_PORT`
  (the `.env.example` template ships 5433; the Compose files fall back to 5432 when it is unset), so
  the host API process reaches it exactly as if it were local.

A database outside the stack is still supported through `DATABASE_URL_OVERRIDE` (managed Postgres, a
sidecar, `?sslmode=require`); in that case `db` is simply unused. The `pnpm docker:*` wrappers are
optional convenience — each is a thin wrapper around
`docker compose -f docker/compose.yaml --env-file .env.docker <command>`, so the Docker path works
without Node and pnpm.

## Container images

Three images, built from two Dockerfiles, published to the GitHub Container Registry by the `images`
job in `.github/workflows/release.yml`.

### What ships

| Image                              | Dockerfile / target    | Role                                                     |
| ---------------------------------- | ---------------------- | -------------------------------------------------------- |
| `custotal-backend:<version>`       | `apps/api` → `runtime` | The API. Production dependencies only, non-root.         |
| `custotal-backend:<version>-tools` | `apps/api` → `tools`   | Prisma CLI + schema engine: migrations and operator jobs |
| `custotal-frontend:<version>`      | `apps/web` → `runtime` | nginx serving the SPA and proxying `/api` and `/health`  |

Published tags, all derived from the release ref:

| Tag pattern                | Example        | Notes                                        |
| -------------------------- | -------------- | -------------------------------------------- |
| `v<major>.<minor>.<patch>` | `v1.0.0`       | The release tag. Prefer this one.            |
| `<major>.<minor>.<patch>`  | `1.0.0`        | Same digest, without the `v`.                |
| `<major>.<minor>`          | `1.0`          | Floating within the minor. Convenience only. |
| `<…>-tools`                | `v1.0.0-tools` | The same three forms, suffixed.              |

**There is no `latest`.** The `-tools` variant is derived as `${CUSTOTAL_TAG}-tools`, so a floating tag
could never resolve the migration job. Upgrades are always an explicit version bump — see
[Upgrades](#upgrades).

All three images are multi-arch (`linux/amd64`, `linux/arm64`), carry an SBOM and a `mode=max`
provenance attestation, are scanned for CRITICAL vulnerabilities before release, and are signed keyless
with Sigstore.

### What the images deliberately do not contain

| Not included                    | Consequence                                                                                     |
| ------------------------------- | ----------------------------------------------------------------------------------------------- |
| Runtime configuration           | Every deployment setting is supplied by the environment ([Configuration](#configuration)).      |
| Secrets                         | No credential is baked or readable from image metadata.                                         |
| `pg_dump` (in the API image)    | Backups run against the `db` container, or the optional `backup` service ([Backups](#backups)). |
| A Prisma CLI (in the API image) | The API cannot migrate itself; `RUN_MIGRATIONS=true` exits with instructions.                   |
| TLS termination                 | `web` serves plain HTTP on 8080; terminate TLS in front of it ([TLS](#tls)).                    |

### Building the images

| Tool           | Version             | Needed for                                |
| -------------- | ------------------- | ----------------------------------------- |
| Docker Engine  | 24+                 | Everything                                |
| Docker Buildx  | bundled with Engine | Multi-platform builds, `imagetools`, bake |
| Docker Compose | v2.24+              | The deployment stack                      |
| Node / pnpm    | 24.24 / 11.29       | Only the `pnpm docker:*` wrapper scripts  |

Building multi-arch requires QEMU on the build host (`docker run --privileged tonistiigi/binfmt
--install all`, or `docker/setup-qemu-action` in CI).

```bash
# 1. All release images through the single build contract (recommended, same as CI).
pnpm docker:bake

# 2. Multi-arch, pushed to a registry of your choice.
docker buildx bake -f docker/bake.hcl \
  --set '*.platform=linux/amd64,linux/arm64' \
  --set 'REGISTRY=registry.example.com/' --set 'TAG=v1.0.0' --push

# 3. Through Compose, which tags the images the deployment file expects.
pnpm docker:build     # docker compose … build --pull
```

`docker/bake.hcl` is the single source of truth for the build context, Dockerfile paths, targets,
build arguments and tags, and both CI and local builds go through it. The release pipeline builds the
same context, Dockerfile and target with the same arguments — passed explicitly rather than through
bake, because tag derivation stays with `docker/metadata-action`. Given identical inputs, any of the
three produces the same image tree.

#### Build arguments

All of them are optional; each default reproduces upstream behaviour. Set them once in `.env.docker`
(forwarded by Compose) or as bake variables, never per command in a deployment.

| Argument                | Default                       | Effect                                                                                                |
| ----------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| `NODE_VERSION`          | `24.24.0`                     | Node base image tag. Must match `.nvmrc` — `pnpm check:toolchain` fails on drift.                     |
| `NGINX_VERSION`         | `stable-alpine`               | nginx runtime tag. **Required by the release pipeline** — set the repository variable before tagging. |
| `VITE_DEFAULT_CURRENCY` | empty → `USD`                 | **Baked into the SPA at build time.** ISO 4217 code.                                                  |
| `NPM_REGISTRY`          | `https://registry.npmjs.org/` | npm/pnpm registry for the install stages.                                                             |
| `APT_MIRROR`            | `http://deb.debian.org`       | Debian archive root for the `openssl` layer. Host only, `http://`.                                    |
| `PRISMA_ENGINES_MIRROR` | `https://binaries.prisma.sh`  | Prisma engine host root — no path suffix.                                                             |
| `NODE_IMAGE`            | `node`                        | Base-image repository (pull-through cache).                                                           |
| `NGINX_IMAGE`           | `nginx`                       | Runtime-image repository (pull-through cache).                                                        |

> **Never pass an empty `NGINX_VERSION`.** It is interpolated into a `FROM` line, and `nginx:-alpine` is
> an unparseable reference. Omit the argument instead of exporting it empty.

In the release pipeline `NODE_VERSION` is read from `.nvmrc`, and `NGINX_VERSION` /
`VITE_DEFAULT_CURRENCY` come from repository variables of the same name. `NGINX_VERSION` is
required — the release refuses to build without a pinned nginx minor — and `VITE_DEFAULT_CURRENCY`
must be set before tagging when the deployment is not USD.

#### Reproducibility

How each base image is pinned, and the drift that remains per image, is documented once in
[docker/README.md → Base-image pinning](../docker/README.md#base-image-pinning). For a fully
reproducible deployment, pin the resulting **digest** rather than the tag
([Pulling the published images](#pulling-the-published-images)).

### Verifying a published image

Every release resolves the three digests, verifies both platform manifests, smoke-tests the published
tags, scans them, and only then signs them. A self-hoster can repeat the important parts:

```bash
# 1. Both platforms present?
docker buildx imagetools inspect ghcr.io/<owner>/custotal-backend:v1.0.0

# 2. Resolve the immutable digest — that release's notes and run summary list it.
docker buildx imagetools inspect ghcr.io/<owner>/custotal-backend:v1.0.0 \
  --format '{{json .Manifest.Digest}}'

# 3. SBOM and provenance travel as attestation manifests in the same index.
docker buildx imagetools inspect --raw ghcr.io/<owner>/custotal-backend:v1.0.0 \
  | jq '.manifests[] | select(.annotations["vnd.docker.reference.type"] == "attestation-manifest")'

# 4. Signature: proves the image was produced by this repository's release
#    workflow for this tag, and was scanned before it was signed.
cosign verify ghcr.io/<owner>/custotal-backend@sha256:<digest> \
  --certificate-identity-regexp \
    'https://github.com/<owner>/<repo>/.github/workflows/release.yml@refs/tags/v.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

# 5. Your own vulnerability scan, on the exact artifact you will run.
docker pull ghcr.io/<owner>/custotal-backend@sha256:<digest>
# The socket path is the Linux default; adjust it on Docker Desktop or a rootless daemon.
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
  aquasec/trivy:latest image --severity CRITICAL --ignore-unfixed \
  ghcr.io/<owner>/custotal-backend@sha256:<digest>
```

A failed `cosign verify` means the image is not the one this repository published — stop and
investigate before deploying.

The release job blocks on every **CRITICAL** finding that has a published fix — `--ignore-unfixed`
only skips advisories upstream has not patched yet — so a published image is one that passed the scan
before it was signed, and a failed scan means nothing was signed. Scanning the digest you are about to
run is still worth doing: your own threat model and scanner database may be stricter than the
pipeline's.

## Docker

Multi-stage images for the API and the SPA, plus a Compose stack that wires them to PostgreSQL 18, are
the fastest supported way to self-host Custotal.

```bash
cp .env.docker.example .env.docker    # set POSTGRES_PASSWORD at minimum
pnpm docker:up                        # builds both images and starts the stack
```

Without Node and pnpm, that second line is
`docker compose -f docker/compose.yaml --env-file .env.docker up -d --build` — the compose file is not
at the repository root, so `-f` is required in addition to the env file.

The workspace is then served from <http://localhost:8080>; PostgreSQL and the API stay on the internal
Compose network. Compose starts four services, plus one that is opt-in:

| Service                 | Role                                                                 |
| ----------------------- | -------------------------------------------------------------------- |
| `db`                    | PostgreSQL 18 with the data directory on a named volume.             |
| `migrate`               | One-shot `prisma migrate deploy` from the API `tools` image (below). |
| `api`                   | Express API on port 4000, non-root, with a `/health` database probe. |
| `web`                   | nginx serving the SPA and proxying `/api` and `/health` to the API.  |
| `backup` (profile only) | Scheduled dump, verification, retention and a freshness healthcheck. |

`backup` is not part of `pnpm docker:up`: it runs under the Compose `backup`
profile so a managed database, a single-container install or a host cron entry
is not forced to carry it. Start it with `pnpm docker:backup:up`; see
[Backups](#backups) for what it does and [Scheduling the backup](../apps/api/docs/restore-procedure.md#scheduling-the-backup-launch-blocking)
for the trade-off against an external cron.

### The configuration file

`.env.docker` at the repository root is the single environment file the stack reads — database
credentials, public origin, image tag, and the application settings (SMTP, locale, retention). Every
`docker compose` command needs `--env-file .env.docker`, because Compose only auto-loads a file named
`.env`. The root `package.json` wraps the recurring commands so the flag is never typed by hand, and
they behave the same in PowerShell, `cmd.exe`, bash and CI:

- `pnpm docker:build`, `pnpm docker:up`, `pnpm docker:down` — build, start/rebuild, stop.
- `pnpm docker:ps`, `pnpm docker:logs` — status and follow logs.
- `pnpm docker:pull` — fetch the pinned images for an upgrade.
- `pnpm docker:migrate` — run the one-shot migration job manually.
- `pnpm docker:parity` — the production images with developer defaults (published ports, no secure
  cookie), for inspecting the real containers.
- `pnpm docker:dev` — the containerized hot-reload stack for working on the code.
- `pnpm docker:backup:up`, `pnpm docker:backup:logs`, `pnpm docker:backup:stop` — the optional
  scheduled backup service (a fifth container, profile `backup`).

Three operator commands are not Compose wrappers but belong to the same day-two workflow:

| Command              | Purpose                                                                                                                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm run doctor`    | Preflight: toolchain versions, env file, password strength, cookie/origin agreement, ports, database reachability and PostgreSQL version, disk and backup freshness. (`run` is required — pnpm ships its own `doctor`.) |
| `pnpm drill:restore` | Scripted restore drill into a scratch database, with a sign-off row for [the drill log](restore-drill-log.md).                                                                                                          |
| `pnpm docker:backup` | One dump on demand, from the host (cron-friendly).                                                                                                                                                                      |

Commands without a wrapper (backups, `exec`, the first administrator) still pass both flags:

```bash
docker compose -f docker/compose.yaml --env-file .env.docker ps
```

To drop the flag entirely for a shell session — not portable to `cmd.exe` or CI — export it:

```bash
export COMPOSE_ENV_FILES=.env.docker    # PowerShell: $env:COMPOSE_ENV_FILES = '.env.docker'
```

Precedence for the `api` container is: built-in defaults (`apps/api/src/config.ts`) → `.env.docker` →
the Compose `environment` blocks, which own `NODE_ENV`, `PORT`, `DATABASE_URL`, `TRUST_PROXY` and
`INSTANCE_ENVIRONMENT`. Compose reads the file twice (for `$…` substitution and as the `api` service's
`env_file`), so the values cannot drift. Any key the file omits keeps its built-in default — see
[Configuration](#configuration) for the key-by-key reference.

> **The Docker stack deliberately does not read the workspace-root `.env`.** That file belongs to
> development: it points at a localhost database and carries development origins and identity
> (`NODE_ENV=development`, `INSTANCE_ENVIRONMENT=development`,
> `APP_PUBLIC_URL=http://localhost:5173`). Reading it in a deployment would silently blend a
> development environment — and its credentials — into production. The two files are never merged:
> `.env` is for `pnpm dev` / `pnpm docker:dev`, `.env.docker` is for the deployment stack.
>
> **`DATABASE_URL` is derived, not written.** The stack composes it from `POSTGRES_USER`,
> `POSTGRES_PASSWORD` and `POSTGRES_DB`, so the credentials handed to the database container and the
> URL the API dials cannot drift. A `DATABASE_URL` written in `.env.docker` is therefore _ignored_ (the
> Compose `environment` block wins over `env_file`); `pnpm check:env` reports it. To use a database
> this stack does not manage — managed PostgreSQL, a sidecar, `?sslmode=require` — set
> `DATABASE_URL_OVERRIDE` instead:
>
> ```dotenv
> DATABASE_URL_OVERRIDE=postgresql://user:pass@db.example.com:5432/custotal?sslmode=require
> ```

`COOKIE_SECURE` must be `true` once TLS terminates in front of `web`, and `APP_PUBLIC_URL` /
`CORS_ORIGINS` must be the exact public origin — invite/reset links and the CSRF origin check depend on
them.

### Pulling the published images

By default the stack builds from this repository (`CUSTOTAL_TAG=local`). To run the images the release
pipeline publishes, set a released tag and the owner-prefixed registry path, then pull:

```dotenv
CUSTOTAL_REGISTRY=ghcr.io/<owner>/
CUSTOTAL_TAG=v1.0.0
```

Keep the `v`: the pipeline tags images with the release ref as-is. One value covers the whole stack —
the API, the SPA, and the `-tools` image the `migrate` service runs. There is no `latest`, so an
upgrade is always an explicit version bump in `.env.docker` followed by `pnpm docker:pull`.

GHCR packages are **private by default**, so the deployment host needs credentials once:

```bash
# A classic PAT with `read:packages` (or a fine-grained token with the same scope).
echo "$GHCR_TOKEN" | docker login ghcr.io -u <github-user> --password-stdin
```

To pin a digest instead of a tag (recommended where reproducibility is audited), keep the file above
and add a local override that pins all three services by the digests listed in that release's notes:

```yaml
# docker/compose.pinned.yaml — run with -f docker/compose.yaml -f docker/compose.pinned.yaml
services:
  migrate:
    image: ghcr.io/<owner>/custotal-backend@sha256:<tools-digest>
  api:
    image: ghcr.io/<owner>/custotal-backend@sha256:<api-digest>
  web:
    image: ghcr.io/<owner>/custotal-frontend@sha256:<frontend-digest>
```

An override wins over the `image:` value Compose derives from `CUSTOTAL_REGISTRY` and `CUSTOTAL_TAG`,
so the tag can still be recorded in `.env.docker` for operators.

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

Because the API image ships no Prisma CLI, `RUN_MIGRATIONS=true` works on the `tools` image only: the
API entrypoint detects the missing CLI, says so, and exits instead of serving an unmigrated database.
To still fold migrations into API start-up — a single-container install — run the API from that image
by pointing the `api` service at it in a Compose override (`services.api.build.target: tools` plus the
matching `-tools` image), then set `RUN_MIGRATIONS=true` in `.env.docker`.

### TLS

`web` serves plain HTTP on port 8080 and is meant to sit behind a TLS-terminating reverse proxy or load
balancer. Forward the original `Host`, `X-Forwarded-For` and `X-Forwarded-Proto` headers and keep
`TRUST_PROXY` set (the Compose default is `1`) so `req.ip` — and therefore rate limiting — resolves to
the real client. Then set `COOKIE_SECURE=true` and point `APP_PUBLIC_URL` / `CORS_ORIGINS` at the exact
public origin.

### Constraints and image verification

The backend is deliberately single-instance: rate limiting is in-process and the purge scheduler is an
in-process timer, so do not scale `api` beyond one replica. Released images are published with an SBOM
and a provenance attestation, scanned for CRITICAL vulnerabilities and signed keyless with Sigstore;
[Verifying a published image](#verifying-a-published-image) has the commands (digest, attestation,
`cosign verify`). File your own scan of the pinned digest alongside the backup and restore records, and
refresh it as part of routine patching.

### Build-time package mirrors

Both images download their npm/pnpm packages during `docker build` from the registry named by the
`NPM_REGISTRY` build argument. It defaults to the official `https://registry.npmjs.org/`, so builds
behave exactly as before when it is omitted. When npmjs.org is slow or unreachable, point it at a
mirror (used for Corepack fetching pnpm and for every `pnpm install`):

```bash
docker build -f apps/api/Dockerfile \
  --build-arg NPM_REGISTRY=your-mirror-registry \
  -t custotal-backend .
```

The Compose stack forwards the same value to both images, so set it once in `.env.docker`; `pnpm
docker:build` and `pnpm docker:up` both pick it up:

```dotenv
NPM_REGISTRY=your-mirror-registry
```

The argument only governs the npm registry; Prisma's database engines are fetched from Prisma's own
binary host, not npm. The full set of mirror arguments is in
[Build arguments](#build-arguments).

## Build and migrate

The from-source path builds the workspace on the host. Container builds are covered in
[Building the images](#building-the-images).

```bash
pnpm install --frozen-lockfile

# Frontend production bundle → apps/web/dist
pnpm build

# API: configure the workspace-root .env first (see below), then:
pnpm --filter @custotal/api db:migrate:deploy
```

## Configuration

Every setting lives in one file per installation path:

- **Docker** — `.env.docker`, from `.env.docker.example`. Compose substitutes from it _and_ injects it
  into the `api` container, so there is only one place to edit.
- **From source** — the workspace-root `.env`, from `.env.example` (the annotated master list). The
  API, the Prisma CLI, the operator scripts and Vite all read it, and only `VITE_`-prefixed keys reach
  the browser.

The application settings are the same in both; only the file, the ownership of a few keys and the
precedence differ. Precedence is built-in defaults → the environment file → the Compose `environment`
block (Docker only).

### Required — a deployment cannot start without these

| Variable                | Where   | Notes                                                                                |
| ----------------------- | ------- | ------------------------------------------------------------------------------------ |
| `POSTGRES_PASSWORD`     | Compose | No default. `docker/compose.yaml` refuses to substitute without it.                  |
| `CUSTOTAL_TAG`          | Compose | Released tag **with** the `v` (`v1.0.0`). `local` builds from source.                |
| `CUSTOTAL_REGISTRY`     | Compose | `ghcr.io/<owner>/` — **trailing slash required**. Unset builds locally.              |
| `DATABASE_URL_OVERRIDE` | Compose | Only for a database Compose does not manage. A plain `DATABASE_URL` is ignored here. |
| `DATABASE_URL`          | Source  | PostgreSQL connection string for the from-source path.                               |

### Required for a correct production deployment

The API boots without these, but each one is either a security defect or a broken feature.

| Variable                                     | Production value                         | If omitted / wrong                                          |
| -------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------- |
| `COOKIE_SECURE`                              | `true` behind TLS                        | Session cookie can travel over plain HTTP                   |
| `APP_PUBLIC_URL`                             | `https://crm.example.com`                | Invite and reset links point at localhost                   |
| `CORS_ORIGINS`                               | `https://crm.example.com` (exact origin) | Cross-origin browser calls blocked; CSRF check fails        |
| `COOKIE_SAMESITE`                            | `lax`                                    | The CSRF origin check depends on it                         |
| `TRUST_PROXY`                                | `1` behind the bundled nginx             | Rate limiting keys every client to the proxy address        |
| `INSTANCE_HOSTNAME`                          | your hostname                            | `localhost` shown on the sign-in screen                     |
| `INSTANCE_ORG_NAME`                          | your organization                        | Sign-in screen shows `Custotal`                             |
| `TENANT_TIMEZONE`                            | IANA zone, e.g. `Europe/Berlin`          | Wrong "overdue" and date-only semantics                     |
| `INSTANCE_ENVIRONMENT`                       | `production` (Compose sets it)           | Sign-in screen reports the wrong environment                |
| `SMTP_HOST` (and port/user/pass/from/secure) | a reachable relay                        | Invite and reset links are only **logged**, never delivered |

`NODE_ENV`, `PORT`, `DATABASE_URL`, `TRUST_PROXY` and `INSTANCE_ENVIRONMENT` are owned by Compose in
the Docker path and are overwritten if you set them in `.env.docker`; in a from-source install you set
them yourself in `.env`.

### Optional tuning

| Variable                                     | Default                     | Purpose                                                                                             |
| -------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------- |
| `SESSION_TTL_HOURS`                          | `8`                         | Idle session lifetime.                                                                              |
| `RESET_TOKEN_TTL_MINUTES`                    | `60`                        | Password-reset / invite token lifetime.                                                             |
| `TEMP_PASSWORD_TTL_DAYS`                     | `7`                         | Lifetime of a temporary credential after a failed invite.                                           |
| `INSTANCE_ALLOW_PASSWORD_RESET`              | `true`                      | Offers the reset flow on the sign-in screen.                                                        |
| `INSTANCE_SETUP_REQUIRED`                    | `false`                     | First-run banner. No setup flow ships; leave it off.                                                |
| `MAINTENANCE_PURGE_ENABLED`                  | `true`                      | In-process daily soft-delete purge. Disable when an external scheduler owns it.                     |
| `MAINTENANCE_PURGE_HOUR` / `_MINUTE`         | `2` / `0`                   | Server-local purge time.                                                                            |
| `BACKUP_DIR`                                 | `./backups`                 | Where the host-side scripts write; inside the `api` container this is the mounted `backups` volume. |
| `BACKUP_RETENTION_DAYS`                      | `30`                        | Retention applied by `pnpm docker:backup` and by the in-stack `backup` service.                     |
| `BACKUP_HOST_DIR`                            | `../backups` from `docker/` | Host directory the `backup` service writes into (same directory by default).                        |
| `BACKUP_INTERVAL_HOURS`                      | `24`                        | Loop interval of the `backup` service; the first dump runs at start.                                |
| `BACKUP_RETRY_SECONDS`                       | `300`                       | Wait before retrying a failed dump, so an outage does not cost a whole cycle.                       |
| `BACKUP_MAX_AGE_HOURS`                       | `48`                        | The service turns unhealthy when the newest dump is older than this.                                |
| `SMTP_PORT`, `SMTP_SECURE`, `SMTP_TEST_MODE` | `587`, `false`, `false`     | Mailer transport. `SMTP_TEST_MODE=true` logs instead of sending.                                    |

The backend also logs **production configuration warnings** at startup for unsafe combinations
(`COOKIE_SECURE=false`, a localhost `APP_PUBLIC_URL`, an empty `CORS_ORIGINS`, an unset `TRUST_PROXY`).
They appear as `warn` entries with `action: "config.warning"` — read the first log lines after a
deploy.

### Single sign-on (OIDC / Keycloak)

Custotal can optionally use a Keycloak-compatible OpenID Connect provider for sign-in alongside
local password accounts. The API is the OIDC relying party: the browser never receives an
authorization code, ID token, access token, or client secret. SSO is disabled unless
`OIDC_ENABLED=true` and every required value is valid; an incomplete, malformed, or insecure
configuration stops the API at startup instead of half-working. `pnpm check:env` applies the same
validation to `.env` / `.env.docker` before a build, and Compose passes every `OIDC_*` key through to
the `api` container.

| Variable                 | Required when enabled           | Notes                                                                                                          |
| ------------------------ | ------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `OIDC_ENABLED`           | no (`false`)                    | Turns the SSO button and endpoints on.                                                                         |
| `OIDC_DISPLAY_NAME`      | no (`SSO`)                      | Button label, e.g. `Keycloak` or your portal name.                                                             |
| `OIDC_ISSUER_URL`        | yes                             | Realm issuer URL, e.g. `https://keycloak.example/realms/custotal`. Fixed HTTPS URL, no query or fragment.      |
| `OIDC_CLIENT_ID`         | yes                             | Confidential Keycloak client id.                                                                               |
| `OIDC_CLIENT_SECRET`     | yes                             | Client secret, at least 16 characters, no surrounding whitespace. **Never a `VITE_*` key.**                    |
| `OIDC_REDIRECT_URI`      | yes                             | Exact callback URL, path `/api/auth/oidc/callback`, e.g. `https://crm.example.com/api/auth/oidc/callback`.     |
| `OIDC_SCOPES`            | no (`openid profile email`)     | Must include `openid` and `email`; `offline_access` is refused.                                                |
| `OIDC_ROLE_CLAIM`        | yes                             | Dot-separated ID-token claim path, e.g. `resource_access.custotal.roles`. No array/bracket or prototype paths. |
| `OIDC_MAP_ADMIN`         | yes (at least one `OIDC_MAP_*`) | Comma-separated exact Keycloak role names mapped to **Administrator**.                                         |
| `OIDC_MAP_MANAGER`       | no                              | Keycloak role names mapped to **Manager**.                                                                     |
| `OIDC_MAP_REP`           | no                              | Keycloak role names mapped to **Sales Rep**.                                                                   |
| `OIDC_MAP_READONLY`      | no                              | Keycloak role names mapped to **Read-only**.                                                                   |
| `OIDC_ID_TOKEN_ALG`      | no (`RS256`)                    | Asymmetric ID-token signing algorithm; the provider must advertise it. HS* and `none` are refused.             |
| `OIDC_SESSION_MAX_HOURS` | no (`8`, 1–168)                 | Absolute SSO session lifetime cap; activity cannot slide a session past it.                                    |

Role names are case-sensitive and may map to only one Custotal role. When a user holds several
mapped roles, the highest wins (`admin > manager > rep > readonly`). There is no default role: an
unmapped user is denied and any existing sessions for that linked account are revoked.

#### Keycloak runbook

1. **Client.** In the realm, create an **OpenID Connect** client (for example `custotal`) with
   **Client authentication** on (confidential), **Standard flow** enabled, and **Direct access grants**
   and **Implicit flow** disabled. Register the exact redirect URI
   `https://<APP_PUBLIC_URL-host>/api/auth/oidc/callback` — no wildcard, query string or fragment.
   Under **Advanced settings**, set **Proof Key for Code Exchange Code Challenge Method** to
   `S256`. Custotal sends PKCE S256 and refuses provider metadata that does not advertise it.
2. **Role mapper (ID token).** Create the Keycloak roles you want to map (for example
   `custotal-admin`, `custotal-manager`, `custotal-rep`, `custotal-viewer`) and assign them to users
   or groups. In the client's **Client scopes → dedicated scope → Mappers**, add a client-role
   mapper whose token claim is `resource_access.<client-id>.roles` (Keycloak's built-in `roles`
   mapper) or any dot-separated claim path such as `realm_access.roles` / a custom path. Set
   **Add to ID token** = **On**, **Multivalued** = **On**, and **JSON type** = **String array**.
   Custotal reads roles only from the validated **ID token**, never from the access token, so a
   mapper that writes only to the access token will result in every SSO login being denied.
3. **Email claims.** Ensure the `email` scope adds `email` and `email_verified: true` to the ID token.
   The first sign-in links a pre-provisioned SSO account only by a **verified** email match; an
   unverified or missing email is denied.
4. **Environment.** Fill in the `OIDC_*` values in `.env.docker` (Docker) or `.env` (source).
   Keep the client secret out of the browser bundle and out of committed files; put it only in the
   deployment's environment/secret store. `OIDC_CLIENT_SECRET` is a server-side secret like
   `POSTGRES_PASSWORD`; rotating it requires updating both Keycloak and the environment and
   restarting `api` (configuration is read at start-up). `OIDC_REDIRECT_URI` must match the
   registered client URL exactly and must share the origin users reach.
5. **Validate.** Run `pnpm check:env` and `pnpm run doctor`, redeploy/restart, and confirm
   `GET /api/health` reports `"sso": { "enabled": true, "displayName": "..." }`. The API needs
   outbound HTTPS access to the issuer; discovery and token/JWKS requests time out after 10 s,
   reject redirects and cross-origin endpoints, and cap response bodies at 512 KiB.
6. **Sessions and logout.** A successful callback creates a fresh `ct_session`; signing out of
   Custotal invalidates only Custotal's session and leaves Keycloak logged in. Back-channel and
   front-channel/logout endpoints are not used. An SSO session is bounded by
   `OIDC_SESSION_MAX_HOURS` (default 8 h) even with activity. A Keycloak role change takes effect on
   the next Custotal sign-in; an existing session keeps its last role until it expires or the user
   is deleted/disabled locally.
7. **Accounts.** Custotal never creates accounts just-in-time. Pre-provision an account in
   **Admin → Users & roles** with **Sign-in method → SSO**, or convert an existing local account
   with **Use SSO** (the conversion removes the password, reset links, and sessions; it is
   one-way). Local accounts are never linked automatically by a matching email — an SSO identity
   can only link to an account explicitly marked as SSO. A deleted user's external identity is
   removed with the account, so re-entry requires provisioning the account again.
8. **Break-glass.** Local accounts remain password accounts and are outside Keycloak policy. Keep
   at least one local administrator for recovery, and do not convert your own account or the last
   local administrator while SSO is being set up. Local password reset/change endpoints refuse SSO
   accounts.

The repository's OIDC integration suite exercises this flow end to end against a disposable real
Keycloak 26.8.2 container that the tests start in Docker with generated credentials and the client
role mapper described above. A local fake provider is kept only for tampered-token and
malformed-claim cases a compliant Keycloak cannot emit.

### Automation / n8n integration

Optional machine-to-machine surface for the parent platform's n8n workflows: a scoped REST API
(`OAuth2 client credentials`, create/read/update only — no deletes, no admin surface) plus signed
event webhooks. Full setup, scopes and the webhook signature-verification snippet live in
[`docs/n8n-integration.md`](./n8n-integration.md); the endpoints are in `docs/api.md`. Disabled by
default.

| Variable                             | Default              | Notes                                                                                                                               |
| ------------------------------------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `AUTOMATION_ENABLED`                 | `false`              | Mounts `/api/automation` (OAuth token + scoped v1 API) and enables the admin **Automation** page.                                   |
| `AUTOMATION_TOKEN_TTL_SECONDS`       | `900`                | Access-token lifetime (60–3600). No refresh tokens; n8n re-authenticates per workflow run.                                          |
| `AUTOMATION_WORKER_ENABLED`          | `AUTOMATION_ENABLED` | Background worker that delivers signed event webhooks.                                                                              |
| `AUTOMATION_WEBHOOK_ALLOWED_ORIGINS` | _(empty)_            | Comma-separated HTTPS origins n8n endpoints may live on; required before any webhook delivers. Origin only — no paths.              |
| `AUTOMATION_WEBHOOK_ALLOWED_CIDRS`   | _(empty)_            | Optional extra destination CIDR allowlist for self-hosted n8n on a private network.                                                 |
| `AUTOMATION_WEBHOOK_KEYS`            | _(empty)_            | Signing keyring, `keyId:base64` entries (32 bytes each, `openssl rand -base64 32`); multiple entries enable zero-downtime rotation. |
| `AUTOMATION_WEBHOOK_ACTIVE_KEY`      | _(empty)_            | Key id used to sign new deliveries; must name an entry above.                                                                       |

`AUTOMATION_ENABLED` is also the gate for the admin API under `/api/admin/automation/*`: with the
flag off, every route 404s and the admin page shows a hint. Machine clients, webhook URLs and
signing secrets are managed in the UI or through those admin endpoints; secrets are returned
exactly once and stored hashed. Automation writes are attributed in the audit trail to the client
and its configured owner.

### Build-time settings

These are inlined into the artifact and cannot be changed at run time. For a released image they are
fixed; for your own build, set them in `.env.docker` / the build environment.

| Variable                | Notes                                                                   |
| ----------------------- | ----------------------------------------------------------------------- |
| `VITE_API_BASE_URL`     | Leave empty for a same-origin deployment (recommended).                 |
| `VITE_ENABLE_MOCKS`     | Must **not** be `true` in production. Never set it for deployed builds. |
| `VITE_DEFAULT_CURRENCY` | ISO 4217 default currency (falls back to `USD`).                        |

The frontend container reads **no** environment variables at run time — the SPA is static files.
Changing a `VITE_` value requires a rebuild, and `VITE_ENABLE_MOCKS` is hard-coded to `false` in the
released image. The API image, by contrast, sets `NODE_ENV=production`, `PORT=4000` and
`HOME=/home/node` at build time and reads everything else at start-up.

### Secrets

There are exactly five secret-bearing values: `POSTGRES_PASSWORD`, `SMTP_PASS`, `OIDC_CLIENT_SECRET`
(when SSO is enabled), the credentials inside `DATABASE_URL_OVERRIDE`, and — after provisioning —
the first administrator's temporary password.

- Keep them only in the environment file (git-ignored), readable by the owner.
- They are passed as environment variables, so they are visible to anyone who can run `docker inspect`
  on the host. Restrict host access accordingly; a Docker/Compose secret store is not wired into this
  stack.
- The password must be **URL-safe**. Compose builds the connection URL by substitution, so `#`, `/`,
  `%` and `@` produce an unparseable string — use `DATABASE_URL_OVERRIDE` if you need one.
- Editing `POSTGRES_PASSWORD` after the first start does **not** change the password inside the volume.
  Run `ALTER USER … PASSWORD …` in the container, or remove the volume (destroying the data).

### The template-password guard

A template password (`CHANGE_ME`, `custotal`, `postgres`, `password`, …) is refused twice:

1. `pnpm check:env` fails before anything is built;
2. the API itself refuses to boot when `NODE_ENV=production` (`apps/api/src/config.ts`).

Without that guard the stack would build for a minute, migrate the database, and then crash-loop `api`,
leaving `web` never started.

## First administrator

There is no registration flow and no seed, so a freshly migrated database has no way to sign in.
Provision the first administrator once the stack is up:

```bash
# Docker
docker compose -f docker/compose.yaml --env-file .env.docker exec \
  -e ADMIN_EMAIL=you@example.com api \
  node scripts/create-admin.ts

# From source
ADMIN_EMAIL=you@example.com pnpm --filter @custotal/api db:create-admin
```

`pnpm docker:create-admin` wraps the first command. If `ADMIN_PASSWORD` is omitted the script prints a
temporary password once and forces a rotation at first sign-in. The script is idempotent and enforces a
single-administrator policy.

## Serving the SPA

The `web` image already does this: nginx serves the built SPA and proxies `/api` and `/health` to the
backend. For a from-source install, serve `apps/web/dist` as static files and reverse-proxy `/api` and
`/health` to the backend process.

Keep the SPA and API on **one origin** so the `ct_session` cookie flows without CORS or `SameSite` edge
cases. If you must split origins, set `VITE_API_BASE_URL` and add the API origin to `CORS_ORIGINS`.

### Verifying the running stack

```bash
curl -fsS https://crm.example.com/healthz                  # nginx is up
curl -fsS https://crm.example.com/health                   # {"db":"ok"} — real database probe
curl -fsS https://crm.example.com/api/health               # org, version, environment
docker compose -f docker/compose.yaml --env-file .env.docker ps
```

`/healthz` is a static liveness answer from nginx. `/health` runs `SELECT 1` against PostgreSQL and
returns `503` when the database is unreachable, so it is the readiness probe to use everywhere.

`/health` proves connectivity, not schema state: it stays green against an unmigrated database. In this
stack the `migrate` gate (`service_completed_successfully`) is what guarantees the schema is current.
If you run the images under your own orchestrator, apply migrations as an init job and gate the API on
it finishing — do not rely on the health probe for that.

Then sign in and confirm that:

- the version on the sign-in screen matches `CUSTOTAL_TAG`;
- a password-reset email arrives (this is the only end-to-end proof that SMTP works);
- the session cookie is marked `Secure` and `HttpOnly` in the browser.

## Backups

**Custody export is not a backup.** Admin → Custody export is an on-demand, admin-only ZIP of every
table in open formats, with `schema.json`, a manifest and `SHA256SUMS`; it is the exit artifact (and
can be replayed into an empty database), not an operational backup. It cannot be scheduled, is never
written to `BACKUP_DIR`, and does not replace the restore drill below. Keep the daily dump as the
recovery path and the export as the proof that leaving is possible.

The backend image deliberately does not ship `pg_dump`, so a dump is produced **inside** a PostgreSQL
18 container and copied out. Two schedulers are supported — use one, not both. Whether one is running
is not the question; whether the newest dump is fresh and restorable is. `pnpm run doctor` answers the
first and `pnpm drill:restore` answers the second.

### In the stack (no cron, no Node)

`pnpm docker:backup:up` starts the optional `backup` service (Compose profile `backup`). It dumps on
`BACKUP_INTERVAL_HOURS` (24 by default; the first dump runs immediately), writes into the host
directory named by `BACKUP_HOST_DIR` (`./backups` by default — outside the Docker volume, so
`docker compose down -v` cannot delete it), verifies the archive with `pg_restore --list` before
renaming it into place, and prunes `custotal-*.dump` files older than `BACKUP_RETENTION_DAYS` after
each success. A failed dump is retried after `BACKUP_RETRY_SECONDS` instead of waiting a full cycle.
The container reports **unhealthy** when the newest dump is older than `BACKUP_MAX_AGE_HOURS`, so
`pnpm docker:ps` doubles as a backup-freshness check.

```bash
pnpm docker:backup:up     # start the scheduler (an opt-in fifth container)
pnpm docker:backup:logs   # follow its log
pnpm docker:backup:stop   # stop scheduling; the rest of the stack keeps running
```

The service runs the pinned `postgres:18-alpine` image — the only place this project ships a
PostgreSQL 18 `pg_dump` — so no image, SBOM entry or build step is added.

### On the host (cron / Task Scheduler)

`pnpm docker:backup` wraps the dump-in-container and copy-out steps and prunes the same retention
window. It survives a stopped stack and needs Node and pnpm on the host:

```bash
# cron — every day at 02:00 (Node is needed only for the wrapper script)
0 2 * * * cd <install-dir> && pnpm docker:backup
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

Dumps accumulate in `BACKUP_DIR` (default `./backups`) and files older than `BACKUP_RETENTION_DAYS`
are pruned. The restore runbook carries a Task Scheduler registration snippet and the checks that
prove the task runs and prunes
([Scheduling the backup](../apps/api/docs/restore-procedure.md#scheduling-the-backup-launch-blocking)).

### What neither scheduler does

Both write to a directory on the same host. A disk failure, a lost VM or a careless `rm -rf` takes the
database and its backups together: add an off-host copy (`rsync`, `scp`, object storage) to the
schedule. On Linux the in-stack service writes dumps as root with mode 600 — retrieve one with
`docker compose -f docker/compose.yaml --env-file .env.docker cp backup:/backups/<file> ./backups/`,
or let `pnpm drill:restore` read it inside a container.

### Proving the backup is real

```bash
# Stop the API so the live counts cannot move during the comparison.
docker compose -f docker/compose.yaml --env-file .env.docker stop api
pnpm drill:restore --backup     # fresh dump → scratch database → counts → spot check → cleanup
pnpm docker:up
```

The drill refuses to touch the application database, drops its scratch database even on failure, and
prints a row for [the quarterly drill log](restore-drill-log.md). Run one per quarter and before any
upgrade whose migrations are destructive
([restore test](../apps/api/docs/restore-procedure.md#test-procedure-launch-gate)).

Soft-deleted records are purged after 30 days. The backend schedules this in-process; to use an
external scheduler instead, set `MAINTENANCE_PURGE_ENABLED=false` and run `pnpm purge` on a timer.
That purge never touches `AuditEvent`.

**Audit trail growth.** Every mutation appends one `AuditEvent` row (about 0.5–2 KB, depending on
the size of the before/after snapshots). The table is append-only and has no retention: it is not
pruned by the 30-day purge and there is no supported command to truncate it. Size it with the
mutation rate — a 10-person team making a few hundred changes a day adds a few hundred megabytes a
year — and treat it like any other customer data in the backup and restore procedure. Because the
migration installs a `BEFORE UPDATE OR DELETE` trigger, deleting rows requires disabling the
trigger; do not do this to "clean up" the trail, and never ship a dump that lacks it (verify the
trigger exists after a restore with `\d+ "AuditEvent"`).

For a from-source install, run `pg_dump` against the database container directly and keep the dump on
the host, then follow the same
[restore procedure](../apps/api/docs/restore-procedure.md).

## Upgrades

Every upgrade is a tag change, and every rollback is either the tag moving back or the pre-upgrade
dump coming back. Establish which one applies **before** starting — the runbook's decision table and
its per-release ledger exist for that question, not for after the fact.

```bash
# Before: prove the target and prove the backup.
pnpm run doctor
pnpm docker:backup
pnpm drill:restore --dump backups/<the dump you just made>

# The move: one tag, one pull, one start.
#   .env.docker: CUSTOTAL_TAG=v1.1.0
pnpm docker:pull    # all three images, including the -tools variant
pnpm docker:up      # the migrate service applies new migrations, then gates api on success

# After: verify, don't assume.
docker compose -f docker/compose.yaml --env-file .env.docker ps   # migrate exited 0, api healthy
curl -fsS https://crm.example.com/health                           # {"db":"ok"}
```

Rollback is a `CUSTOTAL_TAG` (or digest) change back — plus a restore of the pre-upgrade dump first
when the migration was destructive. **From source:** back up, `pnpm run doctor -- --target source`,
pull the revision, `pnpm install --frozen-lockfile`, `db:migrate:deploy`, `pnpm build`, restart.

The full procedure — pre-upgrade gate, verification list, rollback cases and the release ledger — is
the [Upgrade & rollback runbook](../apps/api/docs/upgrade-procedure.md). Either way the backend drains
in-flight requests on `SIGTERM` within a 10-second grace window (`stop_grace_period` is 30 s in
Compose).

## Observability

Structured pino logs go to stdout with request-id correlation; OIDC query values, transaction
cookies, redirect locations and `Set-Cookie` response headers are redacted from request logs. The Compose logging policy caps them at
10 MB × 3 files per service, so a crash-looping container cannot fill the disk; ship them to your log
store and set a retention window (30 days is the product requirement). Forward `level >= 50` events to
an error tracker. Do not index PII — recipient email addresses are withheld from production logs by
design.

## Production checklist

Images and artifact:

- [ ] Release digest recorded; `cosign verify` passes for all three images.
- [ ] Your own vulnerability scan is clean on the digest you will deploy.
- [ ] Both platforms present if you deploy on arm64.

Configuration:

- [ ] `pnpm run doctor` reports no failures; `pnpm check:env` passes; `POSTGRES_PASSWORD` is a real
      URL-safe secret.
- [ ] `COOKIE_SECURE=true`; `APP_PUBLIC_URL` and `CORS_ORIGINS` are the exact `https://` origin.
- [ ] `TRUST_PROXY` and `COOKIE_SAMESITE=lax` set correctly for your topology; `INSTANCE_HOSTNAME`,
      `INSTANCE_ORG_NAME` and `TENANT_TIMEZONE` are real values.
- [ ] SMTP configured and a reset email verified end to end.
- [ ] If SSO is enabled: `OIDC_*` values are complete, `OIDC_REDIRECT_URI` matches the Keycloak client
      exactly, the role mapper is on the ID token, and the client secret is a real secret (never
      `VITE_*`).
- [ ] Startup log shows **no** `action: "config.warning"` entries.
- [ ] `VITE_ENABLE_MOCKS` unset (or `false`) in the frontend build.
- [ ] `pnpm audit` clean; CodeQL and Dependabot alerts reviewed.

Runtime:

- [ ] `db` healthy, `migrate` exited 0, `api` healthy, `web` serving.
- [ ] `/health` returns `{"db":"ok"}` and `/api/health` shows the expected version/environment.
- [ ] First administrator created and its temporary password rotated.
- [ ] TLS valid at the public origin; session cookie is `Secure` and `HttpOnly`.
- [ ] If SSO is enabled: a test account signs in through Keycloak, receives the mapped role, and
      cancellation/error states return to `/login` with a fixed message; local break-glass access
      still works.
- [ ] Daily backup scheduled (in-stack service or host cron, not both) and observed producing dumps;
      `pnpm run doctor` shows a fresh dump; an off-host copy of `backups/` exists.
- [ ] Restore drill executed, passing, and recorded in [the drill log](restore-drill-log.md).
- [ ] Log shipping and 30-day retention configured; error tracker wired up.
- [ ] Images pinned to a released tag — never `latest` — and scanned; `db-data` and `backups` volumes
      persisted outside the containers.
- [ ] Host access to `docker inspect` restricted: the environment file holds credentials and they are
      visible in container metadata.

## Troubleshooting

| Symptom                                                         | Cause                                                               | Fix                                                                                                        |
| --------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD is required` at `up`                         | Not set in `.env.docker`                                            | Set it; Compose refuses to substitute without it.                                                          |
| `api` crash-loops with "database password is a template value"  | `CHANGE_ME`-class password                                          | Set a real secret. An existing volume keeps its old password: `ALTER USER` or remove the volume.           |
| `pull access denied` on `docker:pull`                           | Not logged in, wrong `CUSTOTAL_REGISTRY`, or missing trailing slash | `docker login ghcr.io`; `ghcr.io/<owner>/`.                                                                |
| `manifest unknown` for `…-tools`                                | Tag is wrong or not released                                        | Use a released tag **with** the `v`; check `docker buildx imagetools inspect`.                             |
| `web` never starts, "dependency failed to start"                | `api` unhealthy — usually `db` or `migrate`                         | `docker compose … logs api migrate db`.                                                                    |
| `502` from nginx                                                | `api` container down or restarting                                  | Check `api` health and logs.                                                                               |
| Sign-in page shows the wrong version                            | Stale image, or `CUSTOTAL_TAG` not applied                          | `pnpm docker:pull` then `up -d`; confirm the tag in `.env.docker`.                                         |
| Currency labels unchanged after setting `VITE_DEFAULT_CURRENCY` | It is a **build-time** value                                        | Rebuild the web image, or set the repository variable before tagging a release.                            |
| Reset emails never arrive                                       | `SMTP_HOST` empty — links are only logged                           | Configure SMTP; verify with the reset flow, not the logs.                                                  |
| Rate limiting blocks everyone at once                           | `TRUST_PROXY` unset on a topology without the bundled nginx         | Set `TRUST_PROXY` to the hop count or proxy CIDRs.                                                         |
| `cosign verify` fails                                           | Image was not produced by this repository's release workflow        | Do not deploy; re-pull the digest from the release summary.                                                |
| `backup` container reports unhealthy                            | Newest dump older than `BACKUP_MAX_AGE_HOURS`, or none yet          | `pnpm docker:backup:logs`: DB down, wrong password, or no disk space.                                      |
| `pnpm doctor` runs pnpm's own diagnostics                       | `doctor` is a pnpm built-in command                                 | Use `pnpm run doctor`; the preflight only runs through the script.                                         |
| `pnpm drill:restore` fails with "no Contact row to compare"     | The instance has no data                                            | Create synthetic records, then re-run; an empty drill proves the schema only, not the data.                |
| `drill:restore` says it cannot read the dump                    | Dump is root-owned mode 600 and the operator account cannot read it | Expected on Linux; the drill reads it inside a container. `pnpm docker:backup` produces a host-owned dump. |
