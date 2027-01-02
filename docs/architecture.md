# Architecture

Custotal is a pnpm monorepo: two deployable apps plus one shared library that holds the API contract.

- `apps/api` — Express 5 + Prisma 7 + PostgreSQL REST API.
- `apps/web` — React 19 + Vite 8 + React Router 8 + Tailwind CSS 4 SPA.
- `packages/contracts` — the wire types, role policy and pure validators both apps consume.

Dependencies point one way (apps → packages). The two apps never import each other, so anything they
must agree on lives in `packages/contracts` — see [The shared contract](#the-shared-contract). The
workspace layout and contributor workflow are in [CONTRIBUTING.md](../CONTRIBUTING.md); the container
build graph and deployment files are in [docker/README.md](../docker/README.md).

This document is the public entry point to the design.

## Backend

### Request lifecycle

```
src/index.ts   bootstrap + graceful shutdown (SIGTERM/SIGINT, 10 s grace)
   └─ src/app.ts   createApp() — exported so tests build an identical app
        └─ src/routes/*-routes.ts   validate + authorize + serialize HTTP
             └─ src/services/*-service.ts   business logic, transactions, RBAC scoping
                  └─ src/db.ts   Prisma client via @prisma/adapter-pg
```

Middleware order is fixed in `src/app.ts` and matters:

security headers → CORS allow-list → request-id → request-context → pino-http → scoped JSON body
parser (`/api/import` gets 12 MB, everything else 1 MB, and the scoped parser runs first) →
cookie-parser → `/health` → `sessionLoader` → bindActor → `generalLimiter` (all three only under
`/api`) → routers → 404 → centralized error handler.

`request-context` opens an `AsyncLocalStorage` store holding the correlation id and the client
address; `bindActor` copies the session user onto it. The audit trail reads that store, which is why
no service signature had to grow a request argument. Outside an HTTP request the store is simply
absent and the audit row carries nulls.

### Configuration

All environment variables are parsed and validated eagerly in `src/config.ts`. Invalid `NODE_ENV`,
`INSTANCE_ENVIRONMENT`, or `COOKIE_SAMESITE` values throw at startup. Add new variables there
(typed), never scattered through modules. OIDC settings are parsed by the pure
`src/oidc-config.ts` module so `scripts/check-env.ts` enforces the exact same rules before a build;
when `OIDC_ENABLED` is true, incomplete/insecure URLs, missing or duplicate role mappings, short
secrets, `offline_access`, and non-asymmetric ID-token algorithms all fail startup.

### Errors

Responses use the envelope `{ error: { code, message, details? } }`. Construct them with the
`errors.*` factories in `src/lib/errors.ts` and throw an `Error` subclass; the centralized handler
serializes them and maps Prisma errors (`P2002` → conflict, `P2003` → in_use, `P2025` → not_found).

### Authentication and authorization

Sessions are database-backed: the client holds an opaque token in the HttpOnly `ct_session` cookie,
and only its SHA-256 digest is stored (`Session.tokenHash`). The digest is a lookup index over a
high-entropy random token, not a password KDF — there is no guessable input to slow down — and
passwords are hashed with bcrypt. `sessionLoader` slides an 8-hour idle window. Guards (`requireUser`, `requireCanEdit`, `requireAdmin`, `authedUser`) live in
`src/middleware/auth.ts`. The rules they apply live in `packages/contracts/src/rbac.ts` and are
re-exported by `src/lib/rbac.ts`, because the SPA has to apply the same rules to decide which
controls to render:

- `canEditRole` — admin/manager/rep may write; viewers may not.
- `canViewOwnerScoped` — representatives see only their own owner-scoped records.
- `canMutateOwnerScoped` — admin/manager may write any record; a rep only one they own.

**Optional OIDC SSO (Keycloak-compatible).** The API is the OIDC relying party; the SPA only
navigates to `/api/auth/oidc/login`. Each attempt stores a short-lived `OidcAuthFlow` row (hashed
browser-cookie token, hashed state, nonce, PKCE code verifier, return target) bound to an HttpOnly
`SameSite=Lax` cookie, redirects to the provider with Authorization Code + PKCE S256 + state +
nonce, and consumes that row atomically on the callback. `src/services/oidc-service.ts` owns
discovery caching, a same-origin/no-redirect/bounded-timeout/bounded-size fetch policy, confidential
client authentication, ID-token validation (including explicit signature verification via
`enableNonRepudiationChecks`), and strict claim extraction. All provider tokens are discarded; only
validated identity facts reach `auth-service`. Roles are read only from the validated ID token via a
configurable claim path (`OIDC_ROLE_CLAIM`), mapped exactly to the highest local role
(`admin > manager > rep > readonly`), with no default role.

An account is either local (`authMethod='local'`, password required by a database CHECK constraint)
or SSO (`authMethod='sso'`, password prohibited). `ExternalIdentity` stores the immutable
`(issuer, subject)` → user link (one per user). There is no just-in-time account creation: an
unlinked SSO account is linked on its first sign-in only when the ID token's email matches and
`email_verified` is true; local accounts are never linked automatically. Once linked, email is not
consulted again. Unmapped roles and malformed identity state deny login and revoke existing sessions
for a linked user. SSO sessions carry `absoluteExpiresAt`, which `sessionLoader` enforces and uses
to cap cookie refreshes. Admin creation of SSO accounts and the one-way local→SSO conversion are
audited; linked-account role edits are rejected. Admin user responses expose `ssoLinked`, so the SPA
can mark pending links and keep the initial role editable until the first provider sign-in. OIDC
query parameters, transaction cookies,
redirect locations, and `Set-Cookie` headers are redacted from request logs. Redirect targets are
restricted to safe same-origin relative app paths, and browser failures use fixed codes plus a
request reference rather than provider text.

Ownership itself is per store: an account (and an opportunity, task or interaction) is owned by a
single `ownerId`. A contact has no owner column — it is owned by its creator (`createdBy`) and by the
owner of every account it is linked to, so a rep may maintain the contacts of the accounts they own
even when a colleague created the record. `src/lib/ownership.ts` turns that rule into the service-level
`assertCanMutateOwned` / `assertCanMutateContact` / `assertCanAssignOwner` guards, which run before
`assertNoConflict` because a `409` carries a snapshot the caller may not be allowed to read. Reads are
never owner-scoped for contacts and accounts: both lists stay visible team-wide.

### Data model conventions

- All ids are `uuid` with the database default `uuidv7()`.
- Audit references (`createdBy`, `ownerId`, …) are plain uuid scalars, not foreign keys — except
  `Session` and `PasswordResetToken`, which cascade off `User`.
- Money is stored as `valueMinor` (integer minor units).
- Updates carry the client's `updatedAt`; services call `assertNoConflict`
  (`src/lib/validation.ts`, server-only — it throws the API's `errors.conflict()`) to return `409`
  on a stale write. The guard takes a lazy `() => toX(row)` serializer, so the stored record is
  returned in `error.current` only on the conflict path; the SPA turns it into a load-latest /
  re-apply prompt.
- Soft deletes are used throughout, with a 30-day purge window.

Prisma 7 requires a driver adapter — `src/db.ts` uses `@prisma/adapter-pg`, and datasource URLs live
in `prisma.config.ts` rather than `schema.prisma`.

### Audit trail

`AuditEvent` is an append-only record of every mutation: actor (id plus a name/email snapshot, so a
deleted user stays attributable), action, entity, entity id, a before/after snapshot, the request
correlation id, the client IP and the timestamp.

- **One writer.** `src/lib/audit.ts` exposes `recordAudit(tx, entry)`, and it is the only code that
  inserts. It requires a Prisma transaction client, so atomicity is a type-level rule rather than a
  convention: every mutating service composes its domain write and the audit insert inside one
  `$transaction`, and a failed audit write rolls the mutation back.
- **Snapshots are serializer output.** `before`/`after` are produced by the same
  `toAccount`/`toContact`/`toOpportunity`/… mappers the API returns. Those already omit
  `passwordHash` and token digests, so redaction is structural — a future field cannot leak by being
  forgotten in a scrub list.
- **Append-only in two places.** No application code updates or deletes a row, and the migration
  installs a `BEFORE UPDATE OR DELETE` trigger that raises. The honest limit: the owning database
  role can still disable the trigger or `TRUNCATE` (the test harness truncates between suites), so
  this guards against application bugs and ad-hoc operator mistakes, not a hostile superuser.
- **Coverage.** Domain records, admin users/stages/trash, import templates and commits, sign-in,
  refused sign-in, sign-out and password flows. A mutation that writes nothing (idempotent
  re-complete, reorder of an unchanged list) records nothing; a multi-row operation (CSV import,
  stage reorder, purge run) records one summary event.
- **No retention.** The 30-day soft-delete purge never touches `AuditEvent`; growth is linear in
  mutation count. Reads and exports are not audited (that would be recursive and unbounded).
- **Delivery exceptions.** Invitation email is SMTP I/O, so `createUser` writes its event after the
  final user state is known; import commit keeps its existing per-row partial-success semantics and
  writes one event after the batch.

### Custody export

`GET /api/admin/export/archive` streams one ZIP of the whole workspace. The design is deliberately
small — one registry, one serializer, one container writer.

- **The registry is the only source of truth.** `src/services/custody-export-registry.ts` names each
  table, its columns (in CSV order, derived from the Prisma `select`), its column types, the
  soft-delete column and the foreign-key-safe restore order. `schema.json`, the CSV headers, the
  manifest and the round-trip loader all derive from it; a drift test asserts that the registry
  covers every table in `test/support/schema-tables.ts` minus the two exclusions.
- **JSON is the restore format, CSV is the human format.** JSON preserves exact values (ISO-8601 UTC
  timestamps with milliseconds, `YYYY-MM-DD` date-only columns, inline JSON objects, explicit
  `null`). CSV reuses the audit export's RFC 4180 writer and its formula-injection guard, and is
  documented as not byte-faithful.
- **Manifest last, schema first.** A SHA-256 is only known once an entry has been written, so the
  manifest is the final data entry; `SHA256SUMS` follows it and also covers `manifest.json`. A
  manifest-first layout would need a second database pass for no benefit.
- **Streaming, keyset, sequential.** Each entity is read twice — once for JSON, once for CSV — in
  500-row `id` batches (`cursor`/`skip: 1`, never `OFFSET`), and written through a deflate stream with
  back-pressure on both the compressor and the socket. Nothing is materialised per table and nothing
  is buffered to hash it; a cancelled download stops the reads at the next batch.
- **No ZIP64.** The in-repo writer (`src/lib/zip.ts`, `node:zlib` only) emits deflated entries with
  data descriptors and rejects archives beyond the 32-bit limits. That is the honest boundary for a
  3–15 person instance; a larger workspace is told to use `pg_dump`.
- **Test-only restore.** Production restore remains the `pg_dump` runbook; P0 item 2's acceptance
  criterion is proven by an integration suite that exports a seeded workspace, truncates the
  database, rebuilds it from the archive alone (`test/support/custody-restore.ts`, driven by
  `schema.json` rather than by API code) and compares every table row for row.
- **Exclusions are structural.** `Session` and `PasswordResetToken` are absent from the registry, so
  they cannot be exported by accident; `User.passwordHash` is included on purpose, which the API
  docs, the user guide and the admin page all state plainly.
- **Exports are not audited.** Recording an export would make the archive's row count depend on
  itself and grow the trail on every read. A single structured log line records actor, counts, bytes
  and duration — never row contents.

### Automation (n8n) integration

An optional machine-to-machine surface (`/api/automation`) lets the parent platform's n8n workflows
read and create/update records, and receive signed event webhooks. The design keeps the trust
boundary explicit:

- **Contract first.** Scopes, event names and admin payloads live in
  `packages/contracts/src/automation.ts`; the API, SPA and docs import the same definitions.
- **Separate auth path.** Machine clients authenticate with OAuth2 client credentials
  (short-lived tokens, no refresh); the mount is skipped entirely unless `AUTOMATION_ENABLED=true`,
  and browser-originated automation calls are refused. Requests re-use the existing ownership and
  validation code, scoped either to one owner (`assigned`) or the workspace (`workspace`), which
  requires an explicit admin confirmation.
- **Narrow write surface.** Create/read/update only — no delete, admin, user, import or export
  scopes. Writes are field-allowlisted, idempotent (`Idempotency-Key` deduplicated atomically with
  the write via the audit row) and audited to the client (`actorType: "automation"`,
  `credentialId` = token id) acting for its owner.
- **Content-free outbound webhooks.** Deliveries carry only event id/type/resource id; consumers
  fetch the record through the read API. Destinations are pinned to operator-allowlisted HTTPS
  origins (optionally CIDR-filtered), private/loopback/metadata IPs are refused, redirects are
  never followed, and deliveries are HMAC-SHA256 signed with a keyring that supports rotation.
  A background worker with lease-based claiming retries with backoff and parks `dead` deliveries
  for manual retry.

See `docs/api.md` (“Automation API”) for the endpoints and
[`docs/n8n-integration.md`](n8n-integration.md) for setup.

### Module system

Backend ESM imports use explicit `.ts` extensions (e.g. `from './app.ts'`): Node 24 runs TypeScript
sources directly via type stripping, and the backend tsconfig sets `moduleResolution: NodeNext` and
`allowImportingTsExtensions`.

## Frontend

### Entry and routing

`src/main.tsx` renders `<App/>`; MSW boots only in a development or `demo` build, and only when
`env.mocksEnabled` — see [Mock Service Worker](#mock-service-worker). `src/App.tsx` is the single
route table (React Router data router). Pages are `lazy()`-loaded per chunk, and `RequireAuth` /
`RequireRole role="admin"` gate whole trees.

### Data flow

```
pages & components      (features/*, components/*)
      │ typed functions
      ▼
per-domain services     (features/*/*Api.ts)  — own all '/api/...' paths
      │
      ▼
HTTP client             (src/lib/api.ts)  — base URL + credentials
      │
      ├─ real mode → /api (same origin; Vite dev proxy → api :4000)
      └─ mock mode → MSW intercepts /api/* in the dev server only
```

**Service modules are the only place allowed to import the `api` client or write `/api/...` paths.**
Components fetch through the in-house hooks `useQuery` / `useMutation` in `src/lib/hooks.ts` (there is
no react-query). Domain/DTO types come from `@custotal/contracts/domain` — the same file the API
serializes against — rather than a local copy.

### State and environment

`SessionProvider` (`features/auth/SessionContext.tsx`) and `MetaContext` hold cross-cutting state.
All Vite variables are parsed once in `src/config/env.ts` (`env.apiBaseUrl`, `env.mocksEnabled`,
`env.defaultCurrency`) — read from there, never from `import.meta.env` directly.

### Mock Service Worker

MSW never ships in a production bundle, and mock mode always advertises SSO as disabled because browser
navigation cannot be served by MSW. `src/main.tsx` gates the boot on
`if (import.meta.env.DEV || import.meta.env.MODE === 'demo')` and then on `env.mocksEnabled`;
`src/config/env.ts` resolves that flag as `VITE_ENABLE_MOCKS` in development and `true` for a `demo`
build, which is the one bundle intentionally published without a backend. Both operands are
statically replaced by Vite, so a normal production build folds the condition to `false` and the
bundler drops the entire mock graph.

## The shared contract

The API contract — the JSON shapes, the role policy, and the pure validators — has exactly one
definition: `packages/contracts` (`@custotal/contracts`). Both apps consume it through declared
subpaths (`@custotal/contracts/domain`, `/rbac`, `/validation`); nothing reaches into its `src/`
directory.

The package is **source-only**: it publishes `.ts` files rather than a build artifact. That is
possible because both consumers already resolve TypeScript directly — the API through Node 24's type
stripping, the web app through Vite — and it means a contract change cannot produce two artifacts
that disagree. It also means the package has no build step and no dual ESM/CJS output to keep in
sync.

Where each concern lives:

| Concern                                                                                | Location                                                |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Wire types (every request/response body)                                               | `packages/contracts/src/domain.ts`                      |
| Role policy (`canEditRole`, `canViewOwnerScoped`, `canMutateOwnerScoped`, `ALL_ROLES`) | `packages/contracts/src/rbac.ts`                        |
| Pure validators, enum tuples, import field lists                                       | `packages/contracts/src/validation.ts`                  |
| Presentation only (role labels, components)                                            | `apps/web/src/lib/rbac.ts`, `apps/web/src/components/*` |
| Server-only guards (`assertNoConflict`) and error factories                            | `apps/api/src/lib/{validation,errors}.ts`               |
| Ownership assertions (`assertCanMutateOwned`, `assertCanMutateContact`)                | `apps/api/src/lib/ownership.ts`                         |
| Persistence                                                                            | `apps/api/prisma/schema.prisma`                         |
| Mock server                                                                            | `apps/web/src/mocks/handlers/*`                         |

Changing a payload therefore touches one shared file first, then the layers that consume it:

1. `packages/contracts/src/domain.ts` — the shape itself (plus `validation.ts` if an enum or a
   validator changed).
2. `apps/api/prisma/schema.prisma` (+ migration) and the matching
   `src/services/*-service.ts` / `src/routes/*-routes.ts`.
3. The web service module `apps/web/src/features/*/*Api.ts` that calls the endpoint.
4. The MSW handler `apps/web/src/mocks/handlers/*.ts`, including new query parameters.

The boundary is enforced, not just documented: `eslint.config.mjs` rejects `@custotal/api` from the
web app, `@custotal/web` from the API, and any deep import into `@custotal/contracts/src/*`. pnpm's
isolated linker independently makes an undeclared package unresolvable.

The full endpoint list is in the [API reference](api.md).

## Testing architecture

Vitest runs as one workspace with multiple projects; the root `vitest.config.ts` discovers every
`apps/*/vitest*.config.ts` and `packages/*/vitest*.config.ts`, and each project owns its settings.
`pnpm test` runs all of them; `--project <name>` runs one.

| Tier            | Config                                  | Characteristics                                       |
| --------------- | --------------------------------------- | ----------------------------------------------------- |
| Contracts       | `packages/contracts/vitest.config.ts`   | Pure functions; node environment, no setup.           |
| Frontend        | `apps/web/vitest.config.ts`             | jsdom + Testing Library, CSS stubbed.                 |
| API unit        | `apps/api/vitest.config.ts`             | Pure logic; no DB, no server, no global setup.        |
| API integration | `apps/api/vitest.integration.config.ts` | Supertest against the real app + `TEST_DATABASE_URL`. |
| API e2e         | `apps/api/vitest.e2e.config.ts`         | Black-box HTTP against a real server process.         |

Integration files run sequentially because they share one database. Coverage is declared once in
`apps/api/test/support/vitest-shared.ts` and imported by each API tier config; the contracts project
carries its own thresholds because it has no test database or setup to share.

CI reports coverage for the two applications to Codecov as two flags over one commit — `backend`
(`@custotal/api test:coverage`, all three API tiers, uploaded from the integration job) and
`frontend` (`pnpm test:frontend:coverage`, uploaded from the unit job). Both runs start from the
workspace root so the `SF:` entries are workspace-relative; `codecov.yml` declares the flags, merges
them into one project status and waits for both uploads before posting. Contracts coverage is
enforced locally by its own thresholds but is not uploaded.

## Deployment shape

The API assumes a **single process instance** at this stage (in-memory rate limiting, in-process
purge timer). The web app is a static SPA expected to be served from the same origin as the API.

Four services make up the stack — `db`, one-shot `migrate`, `api`, `web` (nginx serving the SPA and
proxying `/api`) — defined in `docker/compose.yaml`. Development stacks and the build contract live
next to it in `docker/`; see [docker/README.md](../docker/README.md). See
[Self-hosting](self-hosting.md) and
[known limitations](../apps/api/docs/operations-notes.md) for the constraints.
