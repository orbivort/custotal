# syntax=docker/dockerfile:1
#
# Custotal API image — Express 5 + Prisma 7 + PostgreSQL.
#
# The API runs its TypeScript sources directly on Node 24 (native type
# stripping; see apps/api/tsconfig.json), so there is no compile step. The
# "build" stage resolves dependencies, generates the Prisma Client, pre-fetches
# Prisma's migration (schema) engine, and typechecks the code that ships.
#
# The file lives with the app, but the build context is the repository root (the
# workspace manifests and the shared contracts package are build inputs):
#   docker build -f apps/api/Dockerfile -t custotal-backend .
#   docker build -f apps/api/Dockerfile --target tools -t custotal-backend:tools .
# Prefer the single build contract, which also supplies the cache scopes and tags:
#   docker buildx bake -f docker/bake.hcl api
#
# Two targets ship, and they are deliberately different sizes:
#
#   runtime (default) — the API. It carries the production dependency tree only:
#     no Prisma CLI, no TypeScript/Vitest/ESLint/Prettier, no frontend bundler.
#     This is the image that runs continuously, so it is kept as small as the
#     dependency graph allows. It cannot apply migrations (docker/compose.yaml
#     runs those in the `migrate` service; see docker-entrypoint.sh).
#
#   tools — the migration / operator toolchain. It carries the workspace dev
#     install, because that is what provides the Prisma CLI and the schema engine
#     `prisma migrate deploy` uses. docker/compose.yaml builds it for the one-shot
#     `migrate` service, which runs for seconds per upgrade and never
#     continuously, so its size is not on the hot path.
#
# Every network source this build reads is selectable, for builders behind a
# mirror. Each default is upstream's own value, so omitting all of them
# reproduces the original behavior exactly:
#   NODE_IMAGE             base-image repository (default: node) — point it at a
#                          pull-through cache when Docker Hub is slow or blocked.
#   NPM_REGISTRY           npm/pnpm registry (default: registry.npmjs.org).
#   APT_MIRROR             Debian archive root (default: http://deb.debian.org)
#                          for the `openssl` install in `os-deps`.
#   PRISMA_ENGINES_MIRROR  Prisma's engine binary host (default:
#                          binaries.prisma.sh). Engines are not on npm, so
#                          NPM_REGISTRY does not cover them.
#   docker build -f apps/api/Dockerfile \
#     --build-arg NPM_REGISTRY=your-mirror-registry \
#     --build-arg APT_MIRROR=http://your-debian-mirror \
#     --build-arg NODE_IMAGE=your-registry/library/node \
#     -t custotal-backend .
# docker/compose.yaml and docker/bake.hcl forward all of them, so set them once
# in `.env.docker` (group 11) or in the CI environment, not per command.
#
# Node version mirrors .nvmrc / package.json `engines` (^24.19.0). The exact
# release is pinned so image builds are reproducible and never resolve to a
# Node older than the workspace requires. Override with
# `--build-arg NODE_VERSION=<version>` when needed.
ARG NODE_VERSION=24.19.0
# Base-image repository. Declared HERE, in the global scope, because a build
# argument read by a FROM line is only resolved from before the first FROM (see
# apps/web/Dockerfile for the failure mode). A mirror is normally a repository
# PREFIX, not a host rewrite: `--build-arg NODE_IMAGE=mirror.example.com/library/node`
ARG NODE_IMAGE=node

# --- base: Node + the pnpm version pinned in package.json --------------------
FROM ${NODE_IMAGE}:${NODE_VERSION}-bookworm-slim AS base
# Registry for every npm/pnpm download in this build: Corepack fetching pnpm
# below and the `pnpm install` in the install stages. The default is the official
# registry, so omitting the build arg preserves the original behavior. The env
# vars are set here (both tools read the environment, not a config file), which
# keeps every later stage that inherits `base` in sync. Each tool reads a
# different name, so all of them are set:
#   COREPACK_NPM_REGISTRY  Corepack fetching the pnpm version pinned in
#                          package.json (`corepack enable` only writes shims;
#                          the download happens on the first `pnpm` call).
#   PNPM_CONFIG_REGISTRY   pnpm >= 10 no longer reads `npm_config_*`: it only
#                          honors the `pnpm_config_*` / `PNPM_CONFIG_*` prefix.
#                          Setting only `NPM_CONFIG_REGISTRY` silently leaves
#                          pnpm on https://registry.npmjs.org/.
#   npm_config_registry    kept for npm-based tooling invoked during the build.
ARG NPM_REGISTRY=https://registry.npmjs.org/
# Prisma's query and schema engines come from its own binary host, not npm, so
# `NPM_REGISTRY` does not cover them and one more variable is needed. It is set
# in `base` rather than only in `build` because the `tools` target re-fetches an
# engine at run time (`prisma migrate deploy`), which the build-time prefetch in
# `build` cannot satisfy on every platform. The default is Prisma's own host, so
# this is a no-op unless a mirror is selected. Some mirrors serve engines without
# checksums and then additionally need
# `PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1` (never for the official host).
# The value is the HOST ROOT only, with no path and no trailing slash: Prisma
# itself appends `/<channel>/<commit>/<platform>/<engine>` (channel is
# `all_commits` for released commits), so `…/all_commits` here produced
# `…/all_commits/all_commits/<commit>/…` and a 404 on every engine download.
ARG PRISMA_ENGINES_MIRROR=https://binaries.prisma.sh
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    CI=true \
    PNPM_CONFIG_REGISTRY=${NPM_REGISTRY} \
    npm_config_registry=${NPM_REGISTRY} \
    COREPACK_NPM_REGISTRY=${NPM_REGISTRY} \
    PRISMA_ENGINES_MIRROR=${PRISMA_ENGINES_MIRROR}
# pnpm is intentionally NOT pinned here: Corepack resolves it from
# `packageManager` (pnpm@11.21.0) in the root package.json, so it can never
# drift from the workspace contract (`engines.pnpm: ^11.21.0`).
# NOTE: Corepack ships with Node <=24 and is removed in Node 25. Raising
# NODE_VERSION to >=25 requires replacing this bootstrap (e.g. `npm i -g pnpm`).
RUN corepack enable
WORKDIR /app

# --- os-deps: the OS packages Prisma's engines link against ------------------
# Debian slim ships neither `openssl` nor libssl (verified: `ldconfig -p` finds
# no libssl in node:*-bookworm-slim), and Prisma's schema/query engines fail
# their libssl detection without them. Installing the package in this single
# stage gives both shipping targets the same layer instead of duplicating the
# apt step (and its ~7 MB) in each.
FROM base AS os-deps
# Re-declared inside the stage on purpose: an ARG before the first FROM is only
# in scope for FROM itself (the same pitfall documented for NGINX_VERSION in
# apps/web/Dockerfile). Stock Debian is `http://deb.debian.org`; a mirror URL is
# that host's replacement, i.e. one whose `debian` and `debian-security` paths
# are siblings (`http://mirrors.example.com`). It must be http, not https: this
# image ships no ca-certificates (that is why the stock sources are http too), so
# an https mirror fails the handshake with "No system certificates available".
ARG APT_MIRROR=http://deb.debian.org
# The two cache mounts are what make this layer cheap to rebuild: the package
# indices and the downloaded .deb survive between builds, so a rebuild costs
# seconds instead of a full archive round trip. That matters most here — on a
# Debian reached over WSL2/Docker Desktop NAT this single step was measured at
# 475 s of a 709 s build, against 10-20 s for the same install via a nearby
# mirror. `/var/lib/apt` is a cache mount, so it is never committed to the layer;
# that is why the previous `rm -rf /var/lib/apt/lists/*` is gone (it only defeated
# the cache without saving any image size). `sharing=locked` stops concurrent
# builds of the `api` and `migrate` targets from corrupting the shared cache.
# The `if` guard leaves the stock sources untouched — and the layer bit-identical
# — when APT_MIRROR is unset or already the default.
#
# `apt-get upgrade` is what keeps the base image from going stale behind its own
# pin. `node:<version>-bookworm-slim` freezes the Debian packages at the day that
# Node patch was published, and `pull: true` in the release build only re-resolves
# the manifest — it cannot pull a newer `perl-base`. Every package already in the
# base is therefore as old as the pin, and the release pipeline fails on CRITICAL
# findings that have a published fix (not just unfixed ones), so a `+deb12uN`
# security update that shipped after the Node image was built turns a release red
# for a reason this layer can absorb. Upgrading here patches both shipped targets
# (`runtime` and `tools` inherit this stage) in a single layer.
#
# The `Dpkg::Options` pair is not cosmetic: `upgrade` rewrites conffiles that
# `install` never touches, and without `--force-confdef --force-confold` a
# changed conffile stops on an interactive prompt that a container build can
# never answer. `DEBIAN_FRONTEND=noninteractive` covers the rest of debconf.
# The reproducibility this gives up is the same trade the `openssl` install below
# already makes: the layer reflects the archive at build time, so pinning the
# resulting image by digest (not by this base tag) is what makes a deployment
# reproducible.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    if [ -n "${APT_MIRROR}" ] && [ "${APT_MIRROR}" != "http://deb.debian.org" ]; then \
      sed -i "s|http://deb.debian.org|${APT_MIRROR}|g" \
        /etc/apt/sources.list /etc/apt/sources.list.d/*.sources 2>/dev/null || true; \
    fi \
 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
      -o Dpkg::Options::=--force-confdef \
      -o Dpkg::Options::=--force-confold \
 && apt-get install -y --no-install-recommends openssl

# --- runtime-base: the base of the two published targets ---------------------
# npm is part of the Node base image and neither shipped target uses it: installs
# go through pnpm, and migrations plus the operator scripts call the Prisma CLI
# through `node` (docker-entrypoint.sh, docker/compose.yaml). Shipping it anyway
# put the whole of npm's bundled dependency tree — `tar`, `undici`, `tuf-js`, … —
# into the SBOM and into the release vulnerability scan, where a single bundled
# advisory (npm's `tar@7.5.16`) fails a release for a package nothing imports.
# Removing the directory and its two bin links takes it out of the scanned
# filesystem; the bytes remain in the lower base layer, so this is about the
# artifact's surface, not its size.
# `corepack` is left in place: the `pnpm` shim resolves through it, and it lives
# outside the npm package. Only the two bins npm owns are dropped.
# The build stages (`manifests` → `deps`/`prod-deps` → `build`) still inherit
# `os-deps` directly, so a build-time step that shells out to npm keeps working.
FROM os-deps AS runtime-base
RUN rm -rf /usr/local/lib/node_modules/npm \
 && rm -f /usr/local/bin/npm /usr/local/bin/npx

# --- manifests: the files the frozen lockfile is validated against -----------
# Every workspace manifest is copied so `--frozen-lockfile` can prove the
# lockfile is in sync with the workspace; only the API's dependency subtree is
# installed below.
# `--parents` keeps the glob's directory structure under the destination, so this
# one line covers every current AND future workspace package. Listing the
# manifests by hand used to mean that adding a package silently broke
# `--frozen-lockfile` in this image until someone remembered to edit this file.
FROM os-deps AS manifests
COPY --parents pnpm-workspace.yaml pnpm-lock.yaml package.json \
     'apps/*/package.json' 'packages/*/package.json' ./

# --- prod-deps: the API's runtime dependency tree ----------------------------
# Two flags bound the tree, and both are needed:
#   --prod        drops the devDependencies of every project (Prisma CLI,
#                 TypeScript, Vitest, ESLint/Prettier, the frontend bundler).
#   --no-optional drops the optional dependency edges the lockfile resolved for a
#                 production package. The one that matters is `@prisma/client`,
#                 which declares `prisma` (the CLI) and `typescript` as *optional*
#                 peers; because the workspace lockfile pins that resolution, a
#                 `--prod`-only install still unpacks the CLI, Prisma Studio,
#                 `effect`, `pglite` and TypeScript into the virtual store
#                 (~200 MB) although nothing at run time imports them.
# Note that `--filter` does not bound the install on its own: it decides which
# projects get their own `node_modules` linked, but a plain filtered install
# still unpacks every package in the lockfile (~610, including the frontend's
# Vite/MSW toolchain and the root ESLint/Prettier stack) into the shared store.
FROM manifests AS prod-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --no-optional --filter @custotal/api

# --- deps: the full (dev) install, for building and for the tools target -----
# `prisma generate` (build stage) and `prisma migrate deploy` (tools target) both
# need the CLI, which is a devDependency, so these two need the complete subtree
# rather than the `--prod` one.
FROM manifests AS deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @custotal/api...

# --- build: generate the Prisma Client --------------------------------------
# `prisma generate` and `prisma migrate diff` never connect to a database, but
# the Prisma 7 config file reads DATABASE_URL. The placeholder is passed to the
# two commands that need it instead of through `ENV`, so it can never leak into
# the runtime/tools images as a real-looking (and wrong) setting.
FROM deps AS build
COPY tsconfig.base.json ./
COPY apps/api/tsconfig.json apps/api/
COPY apps/api/tsconfig.build.json apps/api/
COPY apps/api/prisma.config.ts apps/api/
COPY apps/api/prisma apps/api/prisma
COPY apps/api/src apps/api/src
COPY apps/api/scripts apps/api/scripts
# The shared contract is source-only: the API imports its .ts files at run time
# through the workspace symlink, so the real sources (not a build artifact) have
# to be present for both `tsc` and the shipped image.
COPY packages/contracts packages/contracts
# `db:generate` emits the client into the package's own source tree
# (apps/api/src/generated/prisma). That path is gitignored AND excluded from the
# build context (.dockerignore keeps a locally generated copy out of the upload),
# so the client used here is always the one produced by this RUN — resolved as
# ordinary project code rather than out of one specific variant of the pnpm
# virtual store.
# The `migrate diff` call downloads the platform schema engine used by
# `migrate deploy`, so the `tools` container never has to fetch it at run time.
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build \
      pnpm --filter @custotal/api db:generate \
 && DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build \
      pnpm --filter @custotal/api exec prisma migrate diff \
        --from-empty --to-schema prisma/schema.prisma --script > /dev/null

# Typecheck gate. The API has no compile step, so without this an image could be
# built from sources that do not typecheck — CI would catch it, but `docker build`
# on a developer machine or a hotfix branch would not.
# `tsconfig.build.json` narrows the program to the code that ships: the package
# tsconfig also covers the test suites, which are not part of the build context.
RUN pnpm --filter @custotal/api exec tsc --noEmit -p tsconfig.build.json

# --- runtime: the API --------------------------------------------------------
FROM runtime-base AS runtime
ENV NODE_ENV=production \
    PORT=4000 \
    HOME=/home/node
# Only the production dependency tree and the code the server executes are
# copied: `src` (with the generated Prisma Client), the operator scripts
# (create-admin / backup / purge), the API manifest, and the shared contract.
# The manifest is not optional — it is what declares `"type": "module"`; without
# it Node would treat the .ts sources as CommonJS and the app would not start.
# The contract is a real runtime dependency: `@custotal/contracts/*` resolves
# through the workspace symlink to `/app/packages/contracts`, so its sources must
# be present here even though the image ships no build step for them.
# The schema, migrations and `prisma.config.ts` are deliberately absent: they are
# inputs to the CLI (the `tools` image has them), and no runtime code reads them.
# `node_modules` must keep its workspace shape — `/app/node_modules/.pnpm` plus
# the package's own links under `/app/apps/api/node_modules` — for pnpm's
# relative symlinks to resolve, so both are copied to the exact paths they were
# installed at.
# Ownership is applied while the layers are written. Do NOT replace the
# `--chown`s with a `chown -R node:node /app` in a later step: that forces
# overlayfs to copy every file up into a new layer (node_modules alone is tens of
# thousands of files), which dominated the whole build (≈14 min on Docker
# Desktop/WSL2).
COPY --from=prod-deps --chown=node:node /app/node_modules /app/node_modules
COPY --from=prod-deps --chown=node:node /app/apps/api/node_modules /app/apps/api/node_modules
COPY --from=build --chown=node:node /app/apps/api/src /app/apps/api/src
COPY --from=build --chown=node:node /app/apps/api/scripts /app/apps/api/scripts
COPY --from=build --chown=node:node /app/apps/api/package.json /app/apps/api/package.json
# The WORKSPACE ROOT manifest, read at run time by src/config.ts for the release
# version (createRequire('../../../package.json') from apps/api/src resolves to
# /app/package.json) and served in the /api/health payload. Omitting it made the
# container crash on start with MODULE_NOT_FOUND, so it is not optional either.
COPY --from=build --chown=node:node /app/package.json /app/package.json
COPY --from=build --chown=node:node /app/packages/contracts/package.json /app/packages/contracts/package.json
COPY --from=build --chown=node:node /app/packages/contracts/src /app/packages/contracts/src
# `--chmod` replaces `RUN chmod +x …` (the file is not executable in the repo).
COPY --chmod=755 apps/api/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# Apache-2.0 §4 requires the license and NOTICE to accompany distributed builds,
# and the MIT/BSD/OFL licenses covering the bundled dependencies require their
# copyright notices to travel with the binaries. THIRD-PARTY-NOTICES.md carries
# both the inventory and the full license texts. They are kept outside the app
# tree so app-level cleanup cannot drop them.
COPY --chown=node:node LICENSE NOTICE THIRD-PARTY-NOTICES.md /usr/share/licenses/custotal/
# The backup directory is mounted as a named volume (docker/compose.yaml) and is
# written to when the in-process purge/backup scripts run: Docker seeds a fresh
# volume with this directory's ownership, so it must belong to `node`. Only these
# two paths are chowned, never recursively — their contents came from the
# `--chown` copies above.
RUN mkdir -p /app/apps/api/backups \
 && chown node:node /app /app/apps/api/backups
# Run as the unprivileged `node` user that ships with the base image.
USER node
WORKDIR /app/apps/api
EXPOSE 4000
# /health is a real database probe (src/app.ts), not just process liveness.
# The 10 s interval is what `web` waits on (`depends_on: service_healthy`), so it
# bounds how long a restarting API keeps the whole stack offline; five retries
# still tolerate a slow database without flapping.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "src/index.ts"]

# --- tools: migrations and one-off operator tasks ---------------------------
# The full workspace tree — i.e. everything the previous single-image design
# shipped to the API: the Prisma CLI, its pre-fetched schema engine, the
# generated client, the schema and the migrations. `pnpm docker:migrate`
# (`docker compose run --rm migrate`) and `node scripts/create-admin.ts` work
# here exactly as documented in docs/self-hosting.md.
# The tree is copied from `build` rather than inherited, because the ownership
# has to change: `prisma migrate deploy` writes into
# node_modules/.pnpm/@prisma+engines@… at run time and the engine download is not
# pre-satisfiable, so the unprivileged user needs to own it. `--chown` applies
# that while the layer is written (never a later recursive `chown`).
FROM runtime-base AS tools
ENV NODE_ENV=production \
    HOME=/home/node
# The dev dependency tree (the Prisma CLI and the engine it links against) plus
# the inputs the CLI actually reads. Copying the whole build stage (`/app`) also
# dragged in every unrelated file that stage happened to hold, so the paths are
# listed instead: `prisma.config.ts` and `src/db-url.ts` are what
# `migrate deploy` resolves the datasource from, `prisma/` holds the schema and
# the migrations, `scripts/` the operator commands, and the two manifests keep
# the workspace (and `"type": "module"`) resolvable for `node scripts/*.ts`.
COPY --from=build --chown=node:node /app/node_modules /app/node_modules
COPY --from=build --chown=node:node /app/apps/api/node_modules /app/apps/api/node_modules
COPY --from=build --chown=node:node /app/apps/api/src /app/apps/api/src
COPY --from=build --chown=node:node /app/apps/api/scripts /app/apps/api/scripts
COPY --from=build --chown=node:node /app/apps/api/prisma /app/apps/api/prisma
COPY --from=build --chown=node:node /app/apps/api/prisma.config.ts /app/apps/api/prisma.config.ts
COPY --from=build --chown=node:node /app/apps/api/package.json /app/apps/api/package.json
COPY --from=build --chown=node:node /app/package.json /app/package.json
COPY --from=build --chown=node:node /app/pnpm-workspace.yaml /app/pnpm-workspace.yaml
COPY --from=build --chown=node:node /app/packages/contracts /app/packages/contracts
# Apache-2.0 §4 requires the license and NOTICE to accompany distributed builds,
# and this target is published and pulled like the other two, so it carries the
# same three files they do (the third-party notices are what the bundled MIT/BSD
# dependencies require).
COPY --chown=node:node LICENSE NOTICE THIRD-PARTY-NOTICES.md /usr/share/licenses/custotal/
USER node
WORKDIR /app/apps/api
