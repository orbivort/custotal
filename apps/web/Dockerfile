# syntax=docker/dockerfile:1
#
# Custotal web image — the Vite-built SPA served by nginx, which also
# reverse-proxies /api and /health to the `api` service so the SPA and the API
# share one origin (the session cookie then needs no CORS/SameSite relaxations).
#
# The file lives with the app, but the build context is the repository root (the
# workspace manifests and the shared contracts package are build inputs):
#   docker build -f apps/web/Dockerfile -t custotal-frontend .
# Prefer the single build contract: docker buildx bake -f docker/bake.hcl web
#
# Build-time configuration (Vite inlines VITE_* variables into the bundle):
#   --build-arg VITE_DEFAULT_CURRENCY=EUR
#
# Every network source this build reads is selectable, for builders behind a
# mirror. Each default is upstream's own value, so omitting all of them
# reproduces the original behavior exactly (see apps/api/Dockerfile for the
# apt/Prisma arguments this image does not need):
#   NODE_IMAGE   base-image repository (default: node) — a pull-through cache
#                when Docker Hub is slow or blocked.
#   NGINX_IMAGE  runtime-image repository (default: nginx), same reasoning.
#   NPM_REGISTRY npm/pnpm registry (default: registry.npmjs.org).
#   docker build -f apps/web/Dockerfile \
#     --build-arg NPM_REGISTRY=your-mirror-registry \
#     --build-arg NODE_IMAGE=your-registry/library/node \
#     -t custotal-frontend .
# docker/compose.yaml and docker/bake.hcl forward all of them, so set them once
# in `.env.docker` (group 11) or in the CI environment, not per command.
# Node version mirrors .nvmrc / package.json `engines` (^24.19.0). The exact
# release is pinned so image builds are reproducible and never resolve to a
# Node older than the workspace requires. Override with
# `--build-arg NODE_VERSION=<version>` when needed.
ARG NODE_VERSION=24.19.0
# nginx image for the runtime stage. Declared HERE — in the global scope, before
# the first FROM — because a build argument referenced by a FROM line is only
# resolved from that global scope. Declaring it next to its FROM (inside a stage)
# leaves the reference empty, and the build dies with
# `failed to parse stage name "nginx:": invalid reference format`.
ARG NGINX_VERSION=stable-alpine
# Image repositories, same global-scope rule as NGINX_VERSION above.
ARG NODE_IMAGE=node
ARG NGINX_IMAGE=nginx

# --- base: Node + the pnpm version pinned in package.json --------------------
FROM ${NODE_IMAGE}:${NODE_VERSION}-bookworm-slim AS base
# Registry for every npm/pnpm download in this build: Corepack fetching pnpm
# below and the `pnpm install` in the deps stage. The default is the official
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
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    CI=true \
    PNPM_CONFIG_REGISTRY=${NPM_REGISTRY} \
    npm_config_registry=${NPM_REGISTRY} \
    COREPACK_NPM_REGISTRY=${NPM_REGISTRY}
# pnpm is intentionally NOT pinned here: Corepack resolves it from
# `packageManager` (pnpm@11.21.0) in the root package.json, so it can never
# drift from the workspace contract (`engines.pnpm: ^11.21.0`).
# NOTE: Corepack ships with Node <=24 and is removed in Node 25. Raising
# NODE_VERSION to >=25 requires replacing this bootstrap (e.g. `npm i -g pnpm`).
RUN corepack enable
WORKDIR /app

# --- deps: install only the web app's dependency subtree --------------------
FROM base AS deps
# `--parents` keeps the glob's directory structure under the destination, so this
# one line covers every current AND future workspace package — adding a package
# must never require editing this file or it will silently break
# `--frozen-lockfile` here.
COPY --parents pnpm-workspace.yaml pnpm-lock.yaml package.json \
     'apps/*/package.json' 'packages/*/package.json' ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @custotal/web...

# --- build: typecheck and bundle the SPA ------------------------------------
FROM deps AS build
COPY tsconfig.base.json ./
COPY apps/web/index.html apps/web/
COPY apps/web/vite.config.ts apps/web/
COPY apps/web/tsconfig.json apps/web/
COPY apps/web/public apps/web/public
COPY apps/web/src apps/web/src
# The shared contract is source-only and is resolved through the workspace
# symlink, so its .ts files must be in the build context for Vite/Rolldown.
COPY packages/contracts packages/contracts
# Explicitly off: mocks are a development-only transport (see src/config/env.ts)
# and must never be baked into a deployed bundle.
ENV VITE_ENABLE_MOCKS=false
ARG VITE_DEFAULT_CURRENCY=
ENV VITE_DEFAULT_CURRENCY=${VITE_DEFAULT_CURRENCY}
RUN pnpm --filter @custotal/web build

# --- runtime: unprivileged nginx serving static files + proxying the API -----
# `stable-alpine` floats across nginx minor releases, so two builds of the same
# commit can ship different servers. It is kept as the default because the exact
# current minor is not knowable offline; pin it per release (and in CI) with
#   --build-arg NGINX_VERSION=1.29.3-alpine
# or replace this with an `@sha256:` digest. See docker/README.md.
# NGINX_VERSION itself is declared at the top of this file: a build argument read
# by a FROM line must live in the global scope, before the first FROM.
FROM ${NGINX_IMAGE}:${NGINX_VERSION} AS runtime
COPY apps/web/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
# Apache-2.0 §4 requires the license and NOTICE to accompany distributed builds,
# and the MIT and OFL licenses covering the bundled React runtime and the IBM Plex
# webfonts require their notices and license text to travel with them.
# THIRD-PARTY-NOTICES.md carries both. Kept out of the nginx web root so they are
# never served as site content.
COPY LICENSE NOTICE THIRD-PARTY-NOTICES.md /usr/share/licenses/custotal/
# The configuration above relocates every writable path under /tmp, because the
# worker runs as the unprivileged `nginx` user (uid 101). nginx creates only the
# leaf directory of a temp path, never its parents, so `/tmp/nginx` must already
# exist and be writable by uid 101 — otherwise the master process aborts with
# `mkdir() "/tmp/nginx/client_body" failed (2: No such file or directory)` and
# the container restart-loops.
RUN mkdir -p /tmp/nginx \
 && chown nginx:nginx /tmp/nginx
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
# The nginx image already provides the unprivileged `nginx` user (uid 101) and
# the configuration above binds port 8080, so no root privileges are required.
# The stock entrypoint scripts are bypassed: they assume write access to
# /etc/nginx, and this image ships a complete nginx.conf.
USER nginx
ENTRYPOINT ["nginx", "-g", "daemon off;"]
