// Custotal — single build contract for every container image.
//
// Local development, CI and the release pipeline all build through this file, so
// the build context, Dockerfile paths, build arguments, targets, tags and cache
// scopes are declared once. Previously each of those was restated in
// docker-compose.yml, .github/workflows/ci.yml and .github/workflows/release.yml,
// and they had already started to diverge.
//
//   docker buildx bake -f docker/bake.hcl                 # all release images
//   docker buildx bake -f docker/bake.hcl api             # just the API
//   docker buildx bake -f docker/bake.hcl dev             # the watch-stack images
//   docker buildx bake -f docker/bake.hcl --set '*.platform=linux/amd64,linux/arm64' --push
//
// Relative paths resolve against this file's directory, so `context = ".."` is
// the repository root and `dockerfile` is relative to that context.

// Node version for both app images. Must equal `.nvmrc` — `pnpm check:toolchain`
// (scripts/check-toolchain.ts) fails the build when they drift.
variable "NODE_VERSION" {
  default = "24.19.0"
}

// Registry every npm/pnpm download goes through during the build. Point it at a
// mirror when registry.npmjs.org is slow or blocked (see docs/self-hosting.md).
variable "NPM_REGISTRY" {
  default = "https://registry.npmjs.org/"
}

// Debian archive root for the `openssl` layer (apps/api, docker/dev.Dockerfile).
// This is the single most expensive download in a cold build, so a nearby mirror
// is the highest-value override here. Default = stock Debian.
variable "APT_MIRROR" {
  default = "http://deb.debian.org"
}

// Prisma's engine binary host — not npm, so NPM_REGISTRY does not cover it.
// Default = Prisma's own host. Host root only: Prisma appends
// `/<channel>/<commit>/<platform>/<engine>` internally, so a suffix here
// (e.g. `/all_commits`) duplicates the channel segment and every download 404s.
variable "PRISMA_ENGINES_MIRROR" {
  default = "https://binaries.prisma.sh"
}

// Repository prefixes for the base images, for a pull-through cache or Docker Hub
// mirror: `node` -> `mirror.example.com/library/node`. Default = upstream repos.
variable "NODE_IMAGE" {
  default = "node"
}

variable "NGINX_IMAGE" {
  default = "nginx"
}

// Image repository prefix and tag. Empty prefix + `local` tag builds only into
// the local image store; the release pipeline passes the GHCR path and the
// release tag instead.
variable "REGISTRY" {
  default = ""
}

variable "TAG" {
  default = "local"
}

target "common" {
  context = ".."
  args = {
    NODE_VERSION          = NODE_VERSION
    NPM_REGISTRY          = NPM_REGISTRY
    APT_MIRROR            = APT_MIRROR
    PRISMA_ENGINES_MIRROR = PRISMA_ENGINES_MIRROR
    NODE_IMAGE            = NODE_IMAGE
    NGINX_IMAGE           = NGINX_IMAGE
  }
  // The layer cache is supplied by whoever runs the build, because it is
  // environment-specific: CI passes the GitHub Actions cache
  //   --set '*.cache-from=type=gha,scope=api' --set '*.cache-to=type=gha,mode=max,scope=api'
  // and a local build uses the Docker daemon's own cache. Hard-coding a backend
  // here would make local builds depend on a registry/CI backend they cannot reach.
}

// --- Release images ---------------------------------------------------------
// Names are the published artifact names (`custotal-backend` /
// `custotal-frontend`), kept for compatibility with existing deployments; the
// source layout is apps/api and apps/web.

target "api" {
  inherits   = ["common"]
  dockerfile = "apps/api/Dockerfile"
  target     = "runtime"
  tags       = ["${REGISTRY}custotal-backend:${TAG}"]
}

// Migration / operator toolchain: the Prisma CLI plus the pre-fetched schema
// engine, published as a `<tag>-tools` variant of the API repository.
target "api-tools" {
  inherits   = ["common"]
  dockerfile = "apps/api/Dockerfile"
  target     = "tools"
  tags       = ["${REGISTRY}custotal-backend:${TAG}-tools"]
}

target "web" {
  inherits   = ["common"]
  dockerfile = "apps/web/Dockerfile"
  target     = "runtime"
  tags       = ["${REGISTRY}custotal-frontend:${TAG}"]
}

// --- Development images -----------------------------------------------------
// Built only on a developer machine; used by docker/compose.dev.yaml. The
// compose services run the `api-dev` / `web-dev` targets with Compose Watch.

target "api-dev" {
  inherits   = ["common"]
  dockerfile = "docker/dev.Dockerfile"
  target     = "api-dev"
  tags       = ["custotal-api-dev:${TAG}"]
}

target "web-dev" {
  inherits   = ["common"]
  dockerfile = "docker/dev.Dockerfile"
  target     = "web-dev"
  tags       = ["custotal-web-dev:${TAG}"]
}

group "default" {
  targets = ["api", "api-tools", "web"]
}

group "dev" {
  targets = ["api-dev", "web-dev"]
}
