# syntax=docker/dockerfile:1
#
# Custotal development image — both apps' dev servers, in one file with two
# targets (`api-dev`, `web-dev`) over a shared `dev-base`.
#
# One file, because the expensive part is identical for both targets: the full
# workspace install (dev dependencies included, so ESLint / Prettier / Stylelint /
# the Prisma CLI and the Vite toolchain all work inside the container). The test
# suites are deliberately NOT in the image — .dockerignore drops them together
# with their Vitest configs — so `pnpm test` keeps running on the host.
# Splitting this into two files would duplicate that layer and let the two dev
# environments drift.
#
# Used only by docker/compose.dev.yaml. Never published: production uses
# apps/api/Dockerfile and apps/web/Dockerfile, which are deliberately minimal.
#
# The container is authoritative for its own filesystem. Compose Watch syncs the
# sources in, which is why there is no `USER`/non-root switch and no bind mount:
# see the header of compose.dev.yaml for the reasoning.

ARG NODE_VERSION=24.19.0
ARG NPM_REGISTRY=https://registry.npmjs.org/
# Base-image repository and Debian archive root, so a developer behind a slow
# Docker Hub or Debian host can point both at a mirror (`pnpm docker:dev` reads
# NPM_REGISTRY from `.env`; the two below are `--build-arg`/bake only). Defaults
# are upstream's, so omitting them changes nothing.
ARG NODE_IMAGE=node
ARG APT_MIRROR=http://deb.debian.org

FROM ${NODE_IMAGE}:${NODE_VERSION}-bookworm-slim AS dev-base
# Re-declared inside the stage: an ARG before the first FROM is only in scope for
# FROM itself.
ARG NPM_REGISTRY
ARG APT_MIRROR
# Registry for every npm/pnpm download in this build (see apps/api/Dockerfile for
# why all three variables have to be set — each tool reads a different one).
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    PNPM_CONFIG_REGISTRY=${NPM_REGISTRY} \
    npm_config_registry=${NPM_REGISTRY} \
    COREPACK_NPM_REGISTRY=${NPM_REGISTRY}
RUN corepack enable
# Prisma's engines link against libssl, which node:*-bookworm-slim does not ship.
# Same mirror indirection and apt cache mounts as `os-deps` in
# apps/api/Dockerfile — the dev image pays this download on every rebuild, so the
# cache matters even more here. `/var/lib/apt` is a cache mount (never committed),
# hence no `rm -rf` for the lists.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    if [ -n "${APT_MIRROR}" ] && [ "${APT_MIRROR}" != "http://deb.debian.org" ]; then \
      sed -i "s|http://deb.debian.org|${APT_MIRROR}|g" \
        /etc/apt/sources.list /etc/apt/sources.list.d/*.sources 2>/dev/null || true; \
    fi \
 && apt-get update \
 && apt-get install -y --no-install-recommends openssl
WORKDIR /app

# Manifests first, then the install: a source edit never invalidates the install
# layer, and the glob keeps the layer correct when a workspace package is added.
COPY --parents pnpm-workspace.yaml pnpm-lock.yaml package.json \
     'apps/*/package.json' 'packages/*/package.json' ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

# Sources for both apps plus the shared contract. Compose Watch keeps them in
# sync afterwards; this copy is what the container boots with.
COPY tsconfig.base.json ./
# Lint/format configuration, so `pnpm lint`, `pnpm lint:css` and
# `pnpm format:check` behave in the container exactly as they do on the host.
# They are root files because ESLint resolves plugins from the config's own
# location, which is why the per-package lint scripts need no local copy.
COPY eslint.config.mjs .prettierrc.json .prettierignore .stylelintrc.json ./
COPY packages/contracts packages/contracts
COPY apps/api/tsconfig.json apps/api/tsconfig.build.json apps/api/prisma.config.ts apps/api/
COPY apps/api/prisma apps/api/prisma
COPY apps/api/src apps/api/src
COPY apps/api/scripts apps/api/scripts
COPY apps/web/index.html apps/web/vite.config.ts apps/web/tsconfig.json apps/web/
COPY apps/web/tsconfig.node.json apps/web/tsconfig.e2e.json apps/web/
COPY apps/web/public apps/web/public
COPY apps/web/src apps/web/src
# The generated Prisma Client is gitignored, so the container must produce its
# own copy before the API can start. The URL is never dialled — `prisma generate`
# only reads it because the Prisma 7 config file requires one to be present.
RUN DATABASE_URL=postgresql://dev:dev@127.0.0.1:5432/dev \
      pnpm --filter @custotal/api db:generate

FROM dev-base AS api-dev
WORKDIR /app/apps/api
EXPOSE 4000
CMD ["pnpm", "dev"]

FROM dev-base AS web-dev
WORKDIR /app/apps/web
EXPOSE 5173
CMD ["pnpm", "dev"]
