# Operations & Known Limitations

Decisions and deferred work recorded after the Node.js 24 best-practices review
(September 2026). Each item is intentional for the current single-instance MVP
stage; revisit when scaling or hardening further.

## 1. Single-instance constraints (deferred scale-out work)

The backend currently assumes **exactly one process instance**:

- **In-memory rate-limit stores** (`src/middleware/rate-limit.ts`). Counters are
  per-process. Running a second replica would multiply the effective limits by
  the replica count and desynchronize per-email brute-force protection.
  _Before the second replica_: swap `express-rate-limit` to a shared store
  (`rate-limiter-redis` + Redis) — the middleware API supports it without
  route changes.
- **Single-runner purge timer.** The daily soft-delete purge is an in-process
  timer armed once the server is listening, so two replicas would both run it.
  _Before the second replica_: move the purge to an external scheduler or guard
  it with a PostgreSQL advisory lock.
- **No APM / metrics agent**. Structured pino logs (stdout, request-id
  correlated) are the observability surface; a diagnostics/maintenance endpoint
  is not implemented. Revisit when event-loop lag and memory trend monitoring
  are needed.

Container images **do** exist: both apps ship a multi-stage Dockerfile
(`apps/api/Dockerfile`, `apps/web/Dockerfile`) that runs as a
non-root user with a container health check, and the release pipeline publishes
them to GHCR with an SBOM and a provenance attestation. `docker/compose.yaml` is
the supported deployment path. A from-source deployment still assumes
`NODE_ENV=production`, `COOKIE_SECURE` (default-on in production), and a process
supervisor (systemd / container runtime) to handle restarts — the app itself
drains in-flight requests on `SIGTERM` within a 10 s grace window
(`src/index.ts`).

## 2. Password hashing stays on bcryptjs

`bcryptjs` (pure JS, 10 rounds) is intentionally kept: it avoids a native
compilation dependency, and at current login volume the event-loop cost is
acceptable. If login traffic grows, migrate to native `bcrypt`/`argon2id` or
Node's built-in `crypto.scrypt` — that requires a rehash-on-login path to
convert existing hashes transparently.

## 3. PATCH cannot clear optional fields to empty

`updateContact` and similar updaters treat an empty/whitespace string as "no
change" (`optionalString(value) ?? existing.field`). There is currently **no
wire format to clear an optional field** (e.g. set `notes` back to null). If
that becomes a product requirement, adopt "explicit `null` clears the field"
in both the API and the frontend, since `undefined` already means "leave
unchanged".

## 4. Environment variables added in this hardening pass

| Variable        | Default                                 | Purpose                                                                                                                                                                                                       |
| --------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRUST_PROXY`   | unset (no proxy trust)                  | Express `trust proxy` setting: hop count (e.g. `1`) or comma-separated proxy IPs/subnets. **Required behind a reverse proxy/LB** so `req.ip` — and therefore rate-limit keying — resolves to the real client. |
| `COOKIE_SECURE` | `true` in production, `false` otherwise | Session-cookie `Secure` flag. Previously defaulted to `false` everywhere.                                                                                                                                     |

Invalid `NODE_ENV`, `INSTANCE_ENVIRONMENT`, or `COOKIE_SAMESITE` values now
fail startup with a descriptive error instead of being silently cast.

`package.json` scripts use `node --env-file-if-exists=../../.env` — the single
workspace-root development file — so a missing `.env` is not an error when the
environment already exports the variables (CI, containers, production).

## 5. Security behavior changes in this hardening pass

- Temporary passwords and password-reset links are **never written to logs**;
  the mailer's SMTP-unconfigured fallback prints the message body only in
  development.
- Login rate limiting keys on **email+IP** (5/min), capping brute force per
  account rather than per source address.
- Client-supplied `X-Request-Id` is honored only if it matches
  `^[A-Za-z0-9_-]{1,64}$`; anything else is replaced by a UUID.
- Every response carries `X-Content-Type-Options: nosniff` and
  `X-Frame-Options: DENY`; HSTS is sent when secure cookies are enabled.
- JSON body limit is **1 MB globally**; only `/api/import/*` accepts up to
  12 MB.
- `scripts/backup.ts` passes pg_dump credentials through `PG*` environment
  variables instead of the command line.
- ESLint runs `eslint-plugin-security` over `apps/api/src` and
  `scripts/`; `@typescript-eslint/no-explicit-any` is enforced there (tests
  excluded).

## 6. Security behavior changes in the MVP remediation pass

- **`GET /api/meta` now requires authentication.** It previously returned the
  full user roster and account index anonymously. `GET /api/health` stays public
  (the sign-in screen depends on it).
- **Admin-only failures return `403 forbidden`** for signed-in non-admins
  (`requireAdmin`); anonymous callers receive `401 unauthorized` so the client
  can re-authenticate.
- **CSRF origin check** (`src/middleware/csrf.ts`) rejects state-changing
  requests (`POST/PATCH/PUT/DELETE`) whose `Origin`/`Referer` is neither the
  request host nor a `CORS_ORIGINS` entry. Requests with no such header
  (server-to-server, curl, tests) pass through. `SameSite=Lax` is retained.
  _Constraint_: if `COOKIE_SAMESITE=none` is ever set, the origin allow-list
  becomes the only CSRF defence — keep `CORS_ORIGINS` minimal and correct.
- **Instance UX flags are environment-driven**:
  `INSTANCE_ALLOW_PASSWORD_RESET` (default `true`) and `INSTANCE_SETUP_REQUIRED`
  (default `false`).
- **Production config warnings** are collected (`env.warnings`) and logged once
  at startup: `COOKIE_SECURE=false`, `APP_PUBLIC_URL` pointing at localhost,
  empty `CORS_ORIGINS`, and unset `TRUST_PROXY`.
- **No recipient email addresses in production logs** — `admin-service` and
  `mailer` keep them only in development diagnostics.

## 7. Deployment runbook (manual gates before launch)

These are operator steps, not code. They are **launch-blocking** where noted.

### 7.1 SMTP delivery for password reset / invitations (launch-blocking)

The mailer (`src/services/mailer.ts`) already uses `nodemailer`; with the
shipped `.env` (`SMTP_HOST=` empty) it degrades to logging and **no email is
delivered**. To enable delivery:

1. Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, and a
   valid `SMTP_FROM` in `.env`.
2. Ensure `SMTP_TEST_MODE` is **not** `true` in the target environment.
3. Set `APP_PUBLIC_URL` to the public frontend origin (invite/reset links are
   built from it).
4. Verify: request a reset from the sign-in screen and confirm the email
   arrives; confirm the link opens `/reset-password?token=…`.
5. If delivery is unavailable, the invitation flow still works: the admin
   receives a one-time temporary password in the create-user response and the
   user is forced to rotate it on first login.

### 7.2 Log retention & error tracking (FR-CC-12 completion)

- Ship stdout logs to the platform's log store and configure **30-day
  retention**.
- Provision an error tracker (e.g. Sentry) and forward `level>=50` events; the
  handler already logs full error objects for 5xx.
- Confirm no PII is indexed: recipient emails are withheld outside development.

### 7.3 Backup & purge scheduling (FR-CC-04, launch-blocking)

**Purge is automatic and in-process.** Once the server is listening it arms a
daily timer that purges soft-deleted records older than 30 days at
`MAINTENANCE_PURGE_HOUR:MAINTENANCE_PURGE_MINUTE` (server-local, default 02:00).
Set `MAINTENANCE_PURGE_ENABLED=false` to disable it when an external scheduler
runs `pnpm purge` instead.

**Backup stays external.** Schedule `pnpm backup` from the OS (details in
`docs/restore-procedure.md`) so it keeps running when the app is down:

- Windows Task Scheduler: daily `pnpm backup` in `apps/api`.
- cron: `0 2 * * * cd /srv/custotal/apps/api && pnpm backup`.

**ADR-0007 — auto purge runs in-process; backup stays external:**

- The purge is bounded, idempotent, off-peak, and I/O-bound (it awaits the Prisma
  pool — it does not block the event loop), and the backend is explicitly
  single-instance (§1), so scheduling it in-process removes the manual scheduler
  gate without a real performance cost. Guards: single-flight (ticks never
  overlap), error-contained (a failure is logged and never reaches the process
  crash handlers), and cancelled on `SIGTERM`.
- Expired candidates are still drained in bounded batches
  (`DEFAULT_PURGE_BATCH_SIZE = 500`) via keyset pagination on the primary key, so
  a large backlog cannot become one long transaction, an unbounded
  `WHERE id IN (...)` list, or a memory spike.
- Backup is deliberately NOT in-process: an independent process keeps backups
  running when the app is down, and keeps `pg_dump`/filesystem concerns out of the
  request-serving process.
- Revisit if the backend scales to multiple replicas: the in-process timer would
  then fire once per replica (the purge is idempotent, so it is safe, but move the
  trigger to a single leader / external scheduler).

### 7.4 Restore test (FR-CC-04, launch-blocking)

Execute the signed-off restore test in
[restore-procedure.md](restore-procedure.md#test-procedure-launch-gate) against
staging before launch; record the date, operator, and evidence in the sign-off
table there.

A full rehearsal — dump, scratch-database restore, all-table comparison, content
spot-check, and the retention/prune check — was executed on the local development
stack on 2026-12-03 and is recorded in
[Restore test record (2026-12-03)](restore-procedure.md#restore-test-record-2026-12-03).
It proves the procedure and the tooling, not the target environment: the staging
run, the scheduler observation, and the in-process purge check are still open, and
those rows block launch.

### 7.5 Reverse proxy / load balancer

- Behind a proxy, set `TRUST_PROXY` (hop count or proxy IPs) so `req.ip`
  resolves to the real client; otherwise rate limiting keys every client to the
  proxy address.
- Keep `CORS_ORIGINS` to the exact frontend origin(s); the CSRF check uses it.
- Single-instance rate limiting is per-process — see §1 before adding replicas.

### 7.6 Performance verification (FR-CC-03, FR-CC-06)

The trigram GIN indexes now exist (migration `20260904121340_init`),
so `ILIKE '%term%'` searches are index-backed. Still required before launch:
benchmark global search against a 100k-contact / 500k-interaction dataset to
confirm the < 2 s budget, and record p95 latency for the core endpoints.

## 8. First-administrator bootstrap (`db:create-admin`, launch-blocking)

User creation is admin-guarded (`POST /api/admin/users`, `requireAdmin`) and there
is no registration flow, so a freshly migrated database has no way to sign in —
no setup wizard (`INSTANCE_SETUP_REQUIRED` is a display flag with no flow behind
it). `scripts/create-admin.ts`, exposed as `db:create-admin`, closes that gap.

`scripts/create-admin.ts`, exposed as `db:create-admin`, closes that gap:

```bash
# from the repo root, with the workspace-root .env loaded
ADMIN_EMAIL=you@example.com pnpm db:create-admin
```

- **Required env**: `ADMIN_EMAIL`. **Optional**: `ADMIN_NAME` (defaults to the
  email local-part) and `ADMIN_PASSWORD`.
- **Non-destructive and idempotent**, keyed on `ADMIN_EMAIL`: it creates the
  admin only if that email is unknown, no-ops if it is already an admin, and
  promotes to admin (without touching the password) if the email exists under a
  different role. It never deletes or rewrites other rows.
- **Single-administrator policy**: before creating or promoting, the script
  checks whether an administrator already exists. If a different administrator
  is present, it refuses to create or promote a second one and exits non-zero
  with a message stating that only one admin user is permitted. Re-running for
  the existing administrator's own email remains a no-op.
- **Credential handling**: when `ADMIN_PASSWORD` is omitted the script generates
  a 12-character temporary password, prints it once, and sets
  `mustChangePassword = true` so the account must rotate it at first sign-in
  (`RequireAuth` redirects to `/change-password`). A supplied `ADMIN_PASSWORD`
  must be at least 8 characters and is treated as the user's own password.
- **Bcrypt cost** matches `auth-service.ts` (`BCRYPT_ROUNDS = 10`) so the written
  hash verifies identically at sign-in.

Launch sequence: `db:migrate:deploy` → `db:create-admin` → sign in → rotate the
password. There is no database seed: demo/mock data lives with the frontend mock
dataset (`apps/web/src/mocks`, enabled via `VITE_ENABLE_MOCKS`), while
the backend integration/e2e suites build their own fixture
(`apps/api/test/fixtures/demo-workspace.ts`).

## 9. CodeQL alert triage (September 2026)

The `security-extended` CodeQL run (`.github/workflows/security.yml`) raised nine
alerts against the v1.0.0 tree. Five were real and are fixed; four are recorded
here because "fixing" them would break a documented flow or would weaken the
signal elsewhere. Suppressions that are expressible in configuration live in
`.github/codeql/codeql-config.yml`; the rest are dismissed per alert in the
Security tab with the reason given below.

### 9.1 Fixed — `js/polynomial-redos` (5 alerts, High)

Reported at the five backend call sites that validated an email address
(`auth-service` login, `admin-service` create/update user, `contact-service`
validate, `import-service` dry run).

The pattern was `^[^\s@]+@[^\s@]+\.[^\s@]+$`. The literal `.` separator is also
matched by `[^\s@]`, so the classes overlap and the engine has many ways to split
a candidate. With an invalid tail (many dots, no satisfying end) the match
backtracks quadratically: measured at **~1.4 s for a 40 kB field**, and the CSV
import endpoint accepts a **12 MB body**, so one request could block the event
loop for minutes. The backend is single-instance (§1), so this was a real
availability problem, not a theoretical one.

Fixed in `src/lib/validation.ts`. `isValidEmail()` is now the single entry point
and the ambiguous pattern is gone:

- An `EMAIL_MAX_LENGTH` cap (254, the RFC 5321 mailbox limit) is applied first,
  so an oversized field is rejected without any matching work at all.
- The shape rules are explicit and linear: exactly one `@` with a non-empty,
  whitespace-free local part, plus a domain of at least two non-empty labels split
  on `.` (each label checked with a single-quantifier character class).
- Replacing the pattern entirely also matters for tooling: "at least one dot in
  the domain" can only be written as a repeated group (`(?:label\.)+label`), which
  CodeQL _and_ ESLint's `security/detect-unsafe-regex` (which flagged the first,
  otherwise linear, rewrite) both have to treat as ambiguous quantifiers.
- Tightened (invalid addresses the loose pattern used to accept): a trailing dot
  and an empty label (`a@b.`, `a@b..c`) are now rejected.
- Pinned by `test/unit/lib/validation.test.ts` (including a hostile-input timing
  assertion) and mirrored for contract parity in
  `apps/web/src/lib/validation.ts`, used by the contact form and the MSW
  handlers.

### 9.2 Dismissed — `js/insufficient-password-hash` (High)

`src/lib/tokens.ts:12` (`hashToken`, `createHash('sha256')`). SHA-256 is used
here as a **lookup digest for opaque session/reset tokens**, not as a password
KDF: the input is `randomBytes(32)` (256 bits of entropy), so there is no
dictionary or offline search to slow down, and only the digest is stored — a
database leak exposes no usable credential. A deliberately slow KDF would instead
put a bcrypt/scrypt cost on **every authenticated request**, because
`sessionLoader` re-hashes the cookie token on each call. Passwords themselves are
hashed with bcrypt (`auth-service.hashPassword`, 10 rounds — §2).
_Disposition_: dismiss as a false positive.

### 9.3 Dismissed — `js/clear-text-logging` (High)

`scripts/create-admin.ts:118` prints the generated temporary administrator
password. That is the point of the script: it is an interactive operator tool
(`db:create-admin`, §8) whose job is to hand the first credential to the person
running it. The value is printed **once**, the account is created with
`mustChangePassword = true`, and the operator is told to share it out of band and
clear their shell history. The application itself never logs credentials (§5,
`admin-service` returns the temporary password in the HTTP response only, and
`admin-service.test.ts` pins that no temporary password reaches the logger), and
the terminal output of a local/`docker compose exec` invocation is not captured
by the container log driver.
_Disposition_: dismiss as "won't fix" (accepted risk). Revisit if the bootstrap
ever stops being an interactive operator step.

### 9.4 Suppressed — `js/missing-token-validation` (High)

`src/app.ts:61` (`cookieParser`). False positive: the query only models sessions
guarded by a package it knows (csurf/lusca). Custotal mounts its own
`csrfProtection` middleware (`src/middleware/csrf.ts`) **before** the routers,
which rejects state-changing requests whose `Origin`/`Referer` is neither the
request host nor a `CORS_ORIGINS` entry, and the session cookie is `SameSite=Lax`
(§6). `csurf` is unmaintained, so satisfying the query literally would mean
shipping a dead dependency. The mitigation is pinned by
`test/unit/middleware/csrf.test.ts` and `test/integration/api/csrf.test.ts`.
_Disposition_: rule excluded in `.github/codeql/codeql-config.yml`, with an
explicit "re-enable this rule if `csrf.ts` is removed or unmounted" instruction.

### 9.5 Suppressed — `js/missing-origin-check` (Medium)

`apps/web/public/mockServiceWorker.js:23`. The file is generated by
`npx msw init` and says "Please do NOT modify this file"; it is re-generated on
every MSW upgrade, so an in-file fix would be lost. It is development-only
tooling — the worker is registered only under `import.meta.env.DEV`
(`src/main.tsx` → `src/mocks/browser.ts`) and is never registered in a deployed
build. Its `message` listener also only ever hears from same-origin documents in
its own scope, which are trusted by definition.
_Disposition_: path ignored in `.github/codeql/codeql-config.yml` (file-scoped:
no signal lost for the rest of the codebase).
