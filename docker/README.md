# Container build and run configuration

Every container asset lives here except the per-app Dockerfiles, which stay with
the app they build (`apps/api/Dockerfile`, `apps/web/Dockerfile`) because their
base images are genuinely different (Node versus nginx).

Building, verifying and deploying the _published_ images — build arguments,
multi-arch output, signature/SBOM checks, and every runtime variable — is covered
in [docs/self-hosting.md](../docs/self-hosting.md#container-images).

## Which file do I use?

| I want to…                                     | Use                                                       |
| ---------------------------------------------- | --------------------------------------------------------- |
| Run the production stack locally               | `pnpm docker:up` → `docker/compose.yaml`                  |
| Schedule backups inside the stack              | `pnpm docker:backup:up` (profile `backup`, fifth service) |
| Rebuild the images and start the stack         | `pnpm docker:up:build`                                    |
| Run the production images with dev defaults    | `pnpm docker:parity` → `+ docker/compose.parity.yaml`     |
| Develop with hot reload inside containers      | `pnpm docker:dev` → `+ docker/compose.dev.yaml`           |
| Develop with hot reload on the host            | `pnpm dev` (no Docker)                                    |
| Build every release image the same way CI does | `pnpm docker:bake` → `docker/bake.hcl`                    |
| Check the compose files parse                  | `pnpm docker:config`                                      |

`docker:up` starts what is already built and waits for the stack to be healthy, so
its exit status means "serving" rather than "containers created"; `docker:build`
and `docker:up` both run `pnpm check:env` first, which fails in a second on a
deployment file the API would reject after a full build (a template
`POSTGRES_PASSWORD`, most often).

All `docker:*` scripts run from the repository root and pass `-f docker/…`, so
paths inside the compose files are relative to `docker/` — `context: ..` is the
repository root, and `.env.docker` is reached as `../.env.docker`.

Two environment files live at the repository root, and they are never merged:

- **`.env.docker`** (gitignored, from `.env.docker.example`) — the deployment
  stack. It holds real credentials and is the single operator-facing file.
- **`.env`** (gitignored, from `.env.example`) — development. It is the same file
  `pnpm dev` uses: the API, the Prisma CLI, Vite and the watch stack all read it,
  so ports and origins cannot disagree between the host and the containers.

Both are passed with `--env-file`, which resolves against the current directory,
not the compose file — which is why the `docker:*` scripts always run from the
repository root.

## Files

- **`compose.yaml`** — the production stack: `db`, one-shot `migrate`, `api`,
  `web`, plus an opt-in `backup` service under the `backup` profile. Single
  origin, no published API port, migrations gated by
  `service_completed_successfully`. The backup service reuses the pinned
  `postgres:18-alpine` image (the only PostgreSQL 18 client in the project) and
  runs `../scripts/backup-service.sh`, bind-mounted read-only: dump to a hidden
  `.part` file, verify with `pg_restore --list`, rename into place, prune by
  `BACKUP_RETENTION_DAYS`, write into `${BACKUP_HOST_DIR:-../backups}` and
  report unhealthy when the newest dump is stale. It is not part of
  `pnpm docker:up`, so the default stack stays four services and a managed
  database is unaffected. See `docs/self-hosting.md#backups`.
- **`compose.parity.yaml`** — an override that runs the _production images_ with
  developer conveniences (published ports, no secure cookie, purge timer off).
  `docker:dev` means the watch stack, so the name follows what this file
  actually does.
- **`compose.dev.yaml`** — the containerized development stack. Both apps run
  their dev servers with Compose Watch; see the header of that file for why the
  sources are synced into the container instead of bind-mounted.
- **`dev.Dockerfile`** — one file with two targets (`api-dev`, `web-dev`) over a
  single `dev-base` stage, so the full workspace install is described once.
- **`bake.hcl`** — the single build contract. CI, the release pipeline and local
  builds all go through it, so the build context, Dockerfile paths, build
  arguments, targets, tags and cache scopes are declared exactly once.
- **No `env/` directory** — the watch stack reads the workspace-root `.env`, so
  there is no separate set of container-only variables to keep in sync.
- **No Keycloak compose service** — the OIDC integration tests start a
  disposable `quay.io/keycloak/keycloak:26.8.2` container through the Docker CLI
  on a random loopback port with generated test credentials, then remove it when
  the suite finishes. It is intentionally not part of the dev or production
  stack; see `apps/api/test/support/keycloak.ts`.

## Image names

The published repositories are `custotal-backend` and `custotal-frontend`, while
the source apps are `apps/api` and `apps/web`. That mismatch is deliberate: the
repository names are a published contract (`CUSTOTAL_REGISTRY` +
`CUSTOTAL_TAG` in every existing deployment resolve them), so renaming them to
match the directory layout would break upgrades for no functional gain. The
compose _service_ is `api`, matching the app.

`bake.hcl` and `compose.yaml` must therefore agree on those names: bake publishes
what compose pulls, and a divergence shows up as a `pull access denied` on
`pnpm docker:pull` for a tag that was published successfully.

## Base-image pinning

Two of the three base images are pinned to a major version and float within it:

| Image      | Declared as                       | Floats across       |
| ---------- | --------------------------------- | ------------------- |
| `node`     | `ARG NODE_VERSION` (`.nvmrc`)     | nothing — exact     |
| `postgres` | `postgres:18-alpine`              | 18.x                |
| `nginx`    | `ARG NGINX_VERSION=stable-alpine` | every nginx release |

The nginx tag is the one real reproducibility gap. It is kept as a build
argument rather than a hard-coded tag because the correct minor is only knowable
from the registry. The release pipeline enforces the pin: the `NGINX_VERSION`
repository variable must be set (e.g. `1.29.3-alpine`) or the release fails
before any image is built, and its value is forwarded as that build argument
(an empty value is never passed — that would produce the unparseable reference
`nginx:-alpine`). Local builds keep the Dockerfile default; pin them explicitly
with `--build-arg NGINX_VERSION=<x.y.z>-alpine` (bake:
`--set 'web.args.NGINX_VERSION=…'`) or by replacing the default with an
`@sha256:` digest. The same mechanism exposes `VITE_DEFAULT_CURRENCY`, the one
environment-specific value a released SPA carries. Dependabot watches both
Dockerfiles (`apps/api`, `apps/web` in `.github/dependabot.yml`) and the compose
images (`/docker`), so a pinned version does not go stale unnoticed.

Two properties of that Node base are normalized at build time rather than inherited, because both
otherwise outlive the pin:

- `os-deps` in `apps/api/Dockerfile` runs `apt-get upgrade`. A version-pinned
  `node:<x.y.z>-bookworm-slim` freezes its Debian packages at the day that Node patch was published,
  and `pull: true` only re-resolves the manifest — it cannot pull a newer `perl-base`. Since the
  release gate fails on CRITICAL findings that have a fix (see
  [docs/self-hosting.md](../docs/self-hosting.md#verifying-a-published-image)), that staleness is a
  failed release, and this layer is where it is absorbed.
- The `runtime` and `tools` targets remove npm (`/usr/local/lib/node_modules/npm` plus its two bins).
  Nothing in a published image runs it — installs use pnpm, migrations and operator scripts call the
  Prisma CLI through `node` — so shipping it only widened the SBOM and the scan.

The Node version is the one that must never drift: `pnpm check:toolchain` fails
if `.nvmrc`, `engines.node`, `bake.hcl` and all three Dockerfile `ARG`s
(`apps/api`, `apps/web`, `docker/dev.Dockerfile`) disagree.

## Build mirrors

Every network source a build reads is a build argument, so the whole stack can be
pointed at nearby mirrors without editing a Dockerfile. Defaults are the upstream
hosts, which means an unset value keeps today's behaviour. See
[docs/self-hosting.md](../docs/self-hosting.md#build-time-package-mirrors) for the
measured cost of each one.

| Argument                | Consumed by                                         | Default                       |
| ----------------------- | --------------------------------------------------- | ----------------------------- |
| `APT_MIRROR`            | `apps/api/Dockerfile` (`os-deps`), `dev.Dockerfile` | `http://deb.debian.org`       |
| `NPM_REGISTRY`          | all three Dockerfiles                               | `https://registry.npmjs.org/` |
| `PRISMA_ENGINES_MIRROR` | `apps/api/Dockerfile` (`base` → `build`, `tools`)   | `https://binaries.prisma.sh`  |
| `NODE_IMAGE`            | all three Dockerfiles                               | `node`                        |
| `NGINX_IMAGE`           | `apps/web/Dockerfile`                               | `nginx`                       |

Where to set them:

| Building via               | Set them in                                                                                                                      |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm docker:build` / `up` | `.env.docker` → _Container images & registry → Package sources for the image builds_ (compose forwards them; `migrate` included) |
| `pnpm docker:dev`          | the workspace-root `.env` (this stack's `--env-file`)                                                                            |
| `pnpm docker:bake` / CI    | bake variables: `APT_MIRROR=… docker buildx bake -f docker/bake.hcl`                                                             |
| raw `docker build`         | `--build-arg NAME=value`                                                                                                         |

`compose.yaml` and `compose.dev.yaml` each declare one `x-build-args` anchor and
all build services reference it, so adding a sixth argument is a one-line change
per file. YAML anchors do not cross files, which is why the block appears twice —
keep the two copies identical.

`PRISMA_ENGINES_MIRROR` takes a **host root**, not a full download path: Prisma
appends `<channel>/<commit>/<platform>/<engine>` itself, so a mirror must serve
that layout at its root. Appending `/all_commits` (the channel) duplicates the
segment and every engine fetch 404s with
`Failed to fetch sha256 checksum at …/all_commits/all_commits/…`.

Two things a mirror cannot fix, for the record: the base-image pull is resolved by
the daemon (`FROM` never reads the environment — that is what `NODE_IMAGE` /
`NGINX_IMAGE` are for, since they change the reference itself), and image
export/unpack is local disk I/O. `apt` additionally carries `--mount=type=cache`
for `/var/cache/apt` and `/var/lib/apt`, so in CI the layer cache
(`--set '*.cache-to=type=gha,mode=max'`, see `bake.hcl`) is what keeps that step
cheap between runs.
