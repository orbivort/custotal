# AGENTS.md

## Repository map

pnpm workspace with a one-way dependency direction (apps → packages):

| Path                 | Contents                                                              |
| -------------------- | --------------------------------------------------------------------- |
| `apps/api`           | Express 5 + Prisma 7 + PostgreSQL REST API (`@custotal/api`)          |
| `apps/web`           | React 19 + Vite 8 + React Router 8 + Tailwind 4 SPA (`@custotal/web`) |
| `packages/contracts` | Shared wire types, RBAC policy, validators (`@custotal/contracts`)    |

`docker/` (compose, Dockerfiles, bake), `scripts/` (toolchain, env, backup) and `docs/`
(architecture, API, self-hosting, user guide) hold no rules of their own. Start with
`docs/architecture.md` and `CONTRIBUTING.md`; `docs/api.md` documents the endpoints.

## Environment and commands

Toolchain: Node `^24.19.0`, pnpm `^11.21.0`, Docker Compose v2.24+. PostgreSQL 18 runs as a
container — never install or start a host PostgreSQL for development (the schema needs `uuidv7()`).

```bash
pnpm install
cp .env.example .env            # PowerShell: Copy-Item .env.example .env
pnpm docker:db:up
pnpm db:generate
pnpm --filter @custotal/api db:migrate:deploy
pnpm --filter @custotal/api db:create-admin   # reads ADMIN_EMAIL from the environment
pnpm dev                        # web :5173, API :4000
```

Quality gate — the definition of done:

```bash
pnpm check && pnpm test          # the gate
pnpm test --project api-unit     # one tier at a time
```

`pnpm check` runs typecheck, ESLint, Stylelint, Prettier, `check:env` and `check:toolchain`; it does
not run tests, hence the explicit `pnpm test`. Tiers: `contracts`, `frontend`, `api-unit`,
`api-integration`, `api-e2e`. Integration and e2e tests use the `<POSTGRES_DB>_test` database; the
harness rejects names that do not end in `_test`.

Test layout: `apps/api/test/{unit,integration,e2e}` (plus `support/`, `factories/`, `fixtures/`);
frontend tests are colocated as `*.test.tsx`. New behaviour ships with a test, a bug fix with a
regression test; changed behaviour, config or endpoints update the docs.

Schema changes: edit `schema.prisma`, author the migration with `pnpm db:migrate`, and commit both.
Never edit an applied migration; deployment runs only `db:migrate:deploy`.

## How to work

1. **Read first, then edit.** Locate the real implementation with search/read tools; do not assume
   file layout or API shapes.
2. **Minimal diffs.** One logical change per branch/PR. No drive-by reformatting, renaming, or
   refactoring outside the request.
3. **Verify, don't claim.** Run the affected checks and report what passed, failed, or was skipped,
   plus the files you changed. Never invent endpoints, config keys, or results.
4. **Scratch work goes to `temp/`** (git-ignored). Never leave debug output, logs, or throwaway
   scripts in tracked paths.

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
- Feature code lives in `apps/web/src/features/<feature>/`. Style with the Tailwind tokens in
  `@theme` (`apps/web/src/index.css`), never ad-hoc hex values.

**Backend rules.**

- Errors use the `errors.*` factories in `apps/api/src/lib/errors.ts` and throw an `Error` subclass.
  Response envelope: `{ error: { code, message, details? } }`.
- Stale writes return `409` via `assertNoConflict`; Prisma errors map in the central handler.
- Authorization uses the guards in `src/middleware/auth.ts` with the policy in
  `packages/contracts/src/rbac.ts`. Never weaken owner scoping or role checks.
- Data conventions: `uuid` primary keys with `uuidv7()`, money as `valueMinor`, soft deletes with a
  30-day purge window, audit references as plain uuid scalars (except `Session` and
  `PasswordResetToken`).

**TypeScript and style.** Strict mode with `verbatimModuleSyntax` and `erasableSyntaxOnly`: use
`import type`, and no enums, namespaces, or parameter properties. No `any` in backend `src/` and
`scripts/` (`eslint-plugin-security` is active); tests are exempt. Module specifiers: API and
`packages/contracts` use explicit `.ts` extensions (NodeNext), the SPA omits them.

**Generated and vendored files.** Never hand-edit `apps/api/src/generated/**` (Prisma output) or
`pnpm-lock.yaml`; change the schema or run `pnpm install` instead.

**Configuration and secrets.**

- One root `.env` for source runs; `.env.docker` for Compose. The two are never merged.
- Only `VITE_*` keys reach the browser and they are baked in at build time — never put a credential
  behind one. `VITE_ENABLE_MOCKS` must not be `true` in production.
- Never commit `.env` files, credentials, tokens, or customer data. Use synthetic data in tests.

**Dependencies.**

- Shared toolchain and framework versions live in the `catalog` in `pnpm-workspace.yaml` and must be
  referenced as `catalog:` (`catalogMode: strict`); bump a shared version in one place.
- New dependency lifecycle scripts require explicit approval in `allowBuilds`; do not bypass
  `strictDepBuilds`. Read the comment on a security override before removing it.

## Commits

- Conventional Commits: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `build:`, `ci:`, `chore:`.
- Commit or push only when asked. Keep the history readable and the PR focused.

## When to stop and ask

- Changing a public API contract outside the change set above.
- Adding a runtime dependency, or changing release workflows or dependency groupings.
- Altering auth, session, or RBAC semantics.
- Restructuring the Prisma schema (new tables or relations, not fields a contract change needs).
- Running destructive database or Docker commands, or rewriting history.

Do not report security issues publicly; follow `SECURITY.md`.
