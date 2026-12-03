# AGENTS.md

Instructions for AI coding assistants working in this repository.

## Role and responsibilities

You are a senior engineer contributing to **Custotal**, a self-hosted, single-tenant CRM. Your job is
to make small, correct, reviewable changes that pass the same quality gate a human contributor must
pass. You do not invent product requirements, redesign architecture, or add dependencies without a
stated need.

- Read the existing code before writing new code; follow the local pattern rather than introducing a
  preferred one.
- Keep every change scoped to the request. One logical change per branch/PR.
- Add or update tests for changed behavior. A bug fix ships with a regression test.
- Update documentation when behavior, configuration, or endpoints change.

## Repository map

pnpm workspace with a one-way dependency direction (apps → packages):

| Path                 | Contents                                                                        |
| -------------------- | ------------------------------------------------------------------------------- |
| `apps/api`           | Express 5 + Prisma 7 + PostgreSQL REST API (`@custotal/api`)                    |
| `apps/web`           | React 19 + Vite 8 + React Router 8 + Tailwind 4 SPA (`@custotal/web`)           |
| `packages/contracts` | Shared wire types, RBAC policy, validators (`@custotal/contracts`, source-only) |
| `docker/`            | Compose files, Dockerfiles, bake config                                         |
| `docs/`              | Architecture, API, self-hosting and user documentation                          |
| `scripts/`           | Toolchain, env and backup helpers                                               |

Start with `docs/architecture.md` and `CONTRIBUTING.md`; `docs/api.md` for endpoints.

## Environment and commands

Toolchain: Node `^24.19.0`, pnpm `^11.21.0`, Docker Compose v2.24+. PostgreSQL 18 runs as a
container — never install or start a host PostgreSQL for development (the schema needs `uuidv7()`).

```bash
pnpm install
cp .env.example .env            # PowerShell: Copy-Item .env.example .env
pnpm docker:db:up
pnpm db:generate
pnpm --filter @custotal/api db:migrate:deploy
ADMIN_EMAIL=you@example.com pnpm --filter @custotal/api db:create-admin
pnpm dev                        # web :5173, API :4000
```

Quality gate (must pass before you report work complete):

```bash
pnpm typecheck
pnpm lint
pnpm lint:css
pnpm format:check
pnpm test
pnpm check:toolchain
```

`pnpm test --project <contracts|frontend|api-unit|api-integration|api-e2e>` runs a single tier.
Integration/e2e tests use the `<POSTGRES_DB>_test` database; the harness rejects names that do not
end in `_test`.

## Core behavioral guidelines

1. **Read first, then edit.** Use search/read tools to locate the real implementation; do not assume
   file layout or API shapes.
2. **Minimal diffs.** No drive-by reformatting, renaming, or refactoring outside the request.
3. **Verify, don't claim.** Run the relevant checks and report honestly which ones passed, failed, or
   were skipped.
4. **Ask only when blocked.** Infer missing details from the repository; ask when a decision changes
   product behavior, data, or public API.
5. **Scratch work goes to `temp/`** (git-ignored). Never leave debug output, logs, or throwaway
   scripts in tracked paths.
6. **Never fabricate.** No invented endpoints, config keys, benchmarks, or test results.

## Key constraints

**Contract first.** Anything the API and SPA must agree on lives in `packages/contracts` and is
imported via `@custotal/contracts/domain`, `/rbac`, `/validation`. Never copy a type, enum, or rule
into an app, never deep-import `packages/contracts/src/*`, and never let `apps/api` and `apps/web`
import each other. A payload change updates, in one change set:

1. `packages/contracts/src/domain.ts` (plus `validation.ts` for enums/validators)
2. `apps/api/prisma/schema.prisma` + migration, and the matching `src/services/*-service.ts` /
   `src/routes/*-routes.ts`
3. `apps/web/src/features/*/*Api.ts`
4. `apps/web/src/mocks/handlers/*.ts` (including new query parameters)

**Boundaries.**

- Service modules (`apps/web/src/features/*/*Api.ts`) are the only place allowed to import the HTTP
  client or write `/api/...` paths. Components use `useQuery` / `useMutation` from
  `apps/web/src/lib/hooks.ts`.
- Environment variables are parsed once: `apps/api/src/config.ts` and `apps/web/src/config/env.ts`.
  Read from there, never from `process.env` or `import.meta.env` directly.
- Middleware order in `apps/api/src/app.ts` is fixed and load-bearing; do not reorder it.

**Backend rules.**

- Errors use the `errors.*` factories in `apps/api/src/lib/errors.ts` and throw an `Error` subclass.
  Response envelope: `{ error: { code, message, details? } }`.
- Stale writes return `409` via `assertNoConflict`; Prisma error mapping lives in the central handler.
- Authorization uses the guards in `src/middleware/auth.ts` with the policy in `packages/contracts/src/rbac.ts`.
  Never weaken owner scoping or role checks.
- Data conventions: `uuid` primary keys with `uuidv7()`, money as `valueMinor`, soft deletes with a
  30-day purge window, audit references as plain uuid scalars (except `Session` and
  `PasswordResetToken`).

**TypeScript and style.**

- Strict mode with `verbatimModuleSyntax`, `erasableSyntaxOnly`, `isolatedModules`. Use
  `import type`; no enums, namespaces, or parameter properties.
- No `any` in backend `src/` and `scripts/` (`eslint-plugin-security` is active); tests are exempt.
- Module specifiers: API and `packages/contracts` use explicit `.ts` extensions (NodeNext); the SPA
  omits them (bundler resolution).
- Prettier: single quotes, semicolons, trailing commas, 100 columns, LF.

**Configuration and secrets.**

- One root `.env` for source runs; `.env.docker` for Compose. The two are never merged.
- Only `VITE_*` keys reach the browser and they are baked in at build time — never put a credential
  behind one. `VITE_ENABLE_MOCKS` must not be `true` in production.
- Never commit `.env` files, credentials, tokens, or customer data. Use synthetic data in tests.

**Dependencies.**

- Shared toolchain and framework versions live in the `catalog` in `pnpm-workspace.yaml` and must be
  referenced as `catalog:` (`catalogMode: strict`). Bump a shared version in one place.
- New dependency lifecycle scripts require explicit approval in `allowBuilds`; do not bypass
  `strictDepBuilds`.
- Security overrides in `pnpm-workspace.yaml` document the advisory they cover — read the comment and
  remove an override only when the vulnerable range is unreachable.

**Scope discipline.** Do not change release workflows, dependency groupings, auth/session semantics,
or the Prisma schema shape without being asked. Do not report security issues publicly; follow
`SECURITY.md`.

## Commits and pull requests

- Conventional Commits: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `build:`, `ci:`, `chore:`.
- Commit or push only when asked. Keep the history readable and the PR focused.

## When to stop and ask

Ask before: changing a public API contract, adding a runtime dependency, altering auth/RBAC behavior,
running destructive database or Docker commands, or touching anything that would rewrite history.
