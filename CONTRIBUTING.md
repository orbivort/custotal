# Contributing to Custotal

Thanks for your interest in improving Custotal. This document explains how to set up the project,
the standards a change must meet, and the review process.

By participating you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways to contribute

- Report bugs and request features using the [issue templates](.github/ISSUE_TEMPLATE).
- Improve documentation (README, `docs/`, inline comments).
- Send a pull request for a bug fix, test improvement, or feature.
- Triage issues, review pull requests, or answer questions in Discussions.

For anything large, **open an issue first** so we can agree on the approach before you invest time.

## Development setup

The [README source setup](README.md#run-from-source) is the single source of truth for
setup, and has both a POSIX and a Windows PowerShell variant. The steps are
repeated below with the contributor-specific notes; if the two ever diverge, the
README wins.

1. **Prerequisites** — Node `^24.24.0`, pnpm `^11.29.2`, and Docker with Compose
   v2.24 or newer. PostgreSQL 18 comes from the `db` service in
   `docker/compose.yaml`; do not install it on the host.
2. **Install dependencies**

   ```bash
   pnpm install
   ```

3. **Configure the environment and start the database** — copy `.env.example` to
   `.env` at the workspace root. The connection string is derived from
   `POSTGRES_*`, so nothing needs editing unless you point at an external
   database. Start PostgreSQL, generate the Prisma client, then apply the
   committed migrations:

   ```bash
   pnpm docker:db:up
   pnpm db:generate
   pnpm --filter @custotal/api db:migrate:deploy
   ```

   The integration/e2e database is a second database in the same container and
   must end in `_test` (`TEST_DATABASE_URL` already points at it):

   ```bash
   docker compose -f docker/compose.yaml -f docker/compose.dev.yaml --env-file .env \
     exec -T db sh -c 'createdb -U "$POSTGRES_USER" "${POSTGRES_DB}_test"'
   ```

4. **Create an administrator** (there is no registration flow):

   ```bash
   ADMIN_EMAIL=you@example.com pnpm --filter @custotal/api db:create-admin
   ```

5. **Start developing**

   ```bash
   pnpm dev
   ```

Set `VITE_ENABLE_MOCKS=true` in `.env` to work on the UI without a database.

One `.env` at the workspace root configures the API, the SPA and the Docker dev
stack. Only `VITE_`-prefixed keys reach the browser — never put a credential
behind one, and run `pnpm check:env` before pushing (`pnpm check` includes it).
Deployments use a separate `.env.docker`; the two are deliberately never merged.

## Quality gate

Every pull request must pass the same checks CI runs (the `quality` job):

```bash
pnpm typecheck        # root project + every workspace project, in dependency order
pnpm lint             # ESLint, whole workspace
pnpm lint:css         # Stylelint (CSS/SCSS changes only)
pnpm format:check
pnpm test             # every Vitest project
pnpm check:toolchain  # Node/pnpm versions across .nvmrc, engines, bake.hcl, Dockerfiles
```

`pnpm check` runs the typecheck and lint halves together. Run `pnpm lint:fix`,
`pnpm lint:css:fix`, or `pnpm format` to fix issues automatically. The project uses Prettier with
single quotes, semicolons, trailing commas, 100-column width, and LF endings.

## The shared contract

Anything the API and the SPA must agree on lives in `packages/contracts` — the wire types, the role
policy and the pure validators. It is imported as `@custotal/contracts/domain`, `/rbac` and
`/validation`; do not copy a type or a rule into an app, and do not import another app's module
(ESLint rejects both).

When you change a payload, update the layers that consume the contract in the same pull request:

1. `packages/contracts/src/domain.ts` (plus `validation.ts` if an enum or validator changed).
2. API: `apps/api/prisma/schema.prisma` (+ a migration) and the matching
   `src/services/*-service.ts` / `src/routes/*-routes.ts`.
3. Web service: the matching `apps/web/src/features/*/*Api.ts`.
4. MSW mock: the matching `apps/web/src/mocks/handlers/*.ts`, including any new query
   parameters.

Service modules are the **only** place allowed to import the HTTP client or write `/api/...` paths.

## Coding standards

- TypeScript is strict (`verbatimModuleSyntax`, `erasableSyntaxOnly`, `isolatedModules`). Use
  `import type` for type-only imports and avoid enums/namespaces/parameter properties.
- Backend `src/` and `scripts/` enforce `@typescript-eslint/no-explicit-any` and run
  `eslint-plugin-security`; tests are exempt from the `any` rule.
- Construct API errors with the `errors.*` factories and throw an `Error` subclass (never a literal).
- Module specifiers follow the consumer: the API and `packages/contracts` use explicit `.ts`
  extensions (Node ESM + type stripping, `moduleResolution: NodeNext`); the SPA omits them
  (`moduleResolution: bundler`).

See [docs/architecture.md](docs/architecture.md) for the full architecture and conventions.

## Testing

The workspace runs Vitest as several projects:

| Tier              | What it covers                                                                                |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `contracts`       | The shared contract's pure functions — no database, no DOM.                                   |
| `api-unit`        | Pure logic — no database, no server.                                                          |
| `api-integration` | Supertest against the real Express app, a test database, and a disposable Keycloak container. |
| `api-e2e`         | Black-box HTTP against a real server process.                                                 |
| `frontend`        | jsdom + Testing Library component and unit tests.                                             |

Run one project with `pnpm test --project <name>`; `pnpm test:api:unit` and friends are shortcuts.

The OIDC integration suite starts a disposable real Keycloak container
(`quay.io/keycloak/keycloak:26.8.2`) on a loopback port with generated test
credentials, so the Docker daemon must be reachable; it removes the container
when the suite finishes. A lightweight local fake provider remains only for
tampered-token and malformed-claim cases a compliant Keycloak cannot produce.

Add tests for new behavior and update existing tests when behavior changes. A bug fix should come
with a regression test.

## Commits and sign-off

- Use [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`,
  `test:`, `refactor:`, `build:`, `ci:`, `chore:`.
- Keep commits focused and the history readable.
- Sign off every commit to certify the [Developer Certificate of Origin](https://developercertificate.org/):

  ```bash
  git commit -s -m "fix: prevent stale session on password change"
  ```

  This adds a `Signed-off-by:` trailer using your Git identity.

## Pull requests

1. Fork the repository and create a topic branch from `main` (e.g. `fix/session-timeout`).
2. Make your change, including tests and documentation.
3. Run the [quality gate](#quality-gate) locally.
4. Open a pull request and fill in the template, linking the issue it addresses.

Reviewers aim to respond within a few business days. Please keep pull requests focused — one logical
change per pull request is easier to review and land.

## Dependency updates

Dependabot proposals have a fixed shape, configured in
[`.github/dependabot.yml`](.github/dependabot.yml):

- **One grouped pull request per week** carries every minor and patch update across the workspace.
- **Major updates arrive as individual pull requests.** They match no group by design, so treat each
  one as a migration: read the upstream breaking-change notes and land it on its own.
- **Security updates are never grouped** and skip the release cooldown, so they open on their own and
  should not wait for the weekly batch.

A consolidated pull request must never contain a major bump. If one shows up inside a group, the
group rules have drifted from that intent — fix `dependabot.yml` in that pull request instead of
merging the mix. If a single bump breaks the batch, exclude that dependency with `exclude-patterns`
and let the rest land rather than closing the whole group.

## Release process

Releases are cut by the workflows under [`.github/workflows/`](.github/workflows) —
`release-prepare.yml`, `release-finalize.yml` and `release.yml` — so a release is a reviewable pull
request rather than a command run on a maintainer's laptop:

1. **Prepare** — a maintainer dispatches `Release: prepare` with the next SemVer version (for example
   `1.1.0`). It refuses a version whose tag already exists, bumps `version` in every workspace
   manifest (the root `package.json` and each project under `apps/` and `packages/`, discovered from
   the pnpm workspace), drafts the `CHANGELOG.md` entry from the `## [Unreleased]` section, pushes
   `release/vX.Y.Z`, and opens a `chore(release): vX.Y.Z` pull request.
2. **Review and merge** — edit the changelog on the pull request branch, then merge. **Merging is the
   approval**: nothing is tagged or published before that point.
3. **Finalize and publish** — the merged pull request triggers `Release: finalize`, which verifies
   that the merged tree carries the requested version and a matching changelog section, tags the merge
   commit, publishes the GitHub Release with notes extracted from `CHANGELOG.md`, and pushes the
   `custotal-backend` and `custotal-frontend` images to GHCR.

Changes to the release tooling go through a pull request like any other change: pushing them straight
to `main` skips review and the `dependency-review` job, which only runs on pull requests.

## Reporting security issues

Do not open a public issue. Follow [SECURITY.md](SECURITY.md).
