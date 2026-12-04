# Known Limitations

Deliberate constraints and deferred work in the current single-instance release. Each item is a
decision, not an oversight: revisit it when the deployment scales or hardens further.

## 1. Single-instance constraints (deferred scale-out work)

The backend assumes **exactly one process instance**:

- **In-memory rate-limit stores** (`src/middleware/rate-limit.ts`). Counters are per-process.
  Running a second replica would multiply the effective limits by the replica count and
  desynchronize per-email brute-force protection. _Before the second replica_: swap
  `express-rate-limit` to a shared store (`rate-limit-redis` + Redis) — the middleware API supports
  it without route changes.
- **Single-runner purge timer.** The daily soft-delete purge is an in-process timer armed once the
  server is listening, so two replicas would both run it. _Before the second replica_: move the
  purge to an external scheduler or guard it with a PostgreSQL advisory lock.
- **No APM / metrics agent.** Structured pino logs (stdout, request-id correlated) are the
  observability surface; a diagnostics or maintenance endpoint is not implemented. Revisit when
  event-loop lag and memory-trend monitoring are needed.

Container images **do** exist: both apps ship a multi-stage Dockerfile (`apps/api/Dockerfile`,
`apps/web/Dockerfile`) that runs as a non-root user with a container health check, and the release
pipeline publishes them to GHCR with an SBOM and a provenance attestation. `docker/compose.yaml` is
the supported deployment path. A from-source deployment still assumes `NODE_ENV=production`,
`COOKIE_SECURE` (default-on in production), and a process supervisor (systemd / container runtime) to
handle restarts — the app itself drains in-flight requests on `SIGTERM` within a 10 s grace window
(`src/index.ts`).

### Why the purge is in-process and the backup is not

- The purge is bounded, idempotent, off-peak and I/O-bound (it awaits the Prisma pool rather than
  blocking the event loop), and the backend is single-instance by design, so scheduling it in-process
  removes a manual gate at no real cost. Guards: single-flight (ticks never overlap), error-contained
  (a failure is logged and never reaches the process crash handlers), and cancelled on `SIGTERM`.
- Expired candidates are drained in bounded batches (`DEFAULT_PURGE_BATCH_SIZE = 500` in
  `src/services/purge-service.ts`) via keyset pagination on the primary key, so a large backlog cannot
  become one long transaction, an unbounded `WHERE id IN (...)` list, or a memory spike.
- The backup is deliberately **not** in-process: an independent process keeps dumps coming when the
  app is down, and keeps `pg_dump` and filesystem concerns out of the request-serving process. See
  [Backup & Restore Runbook](restore-procedure.md).
- With multiple replicas the timer would fire once per replica — safe, because the purge is
  idempotent, but move the trigger to a single leader or an external scheduler.

## 2. Password hashing stays on bcryptjs

`bcryptjs` (pure JS) is intentionally kept: it avoids a native compilation dependency, and at current
login volume the event-loop cost is acceptable. If login traffic grows, migrate to native
`bcrypt`/`argon2id` or Node's built-in `crypto.scrypt` — that requires a rehash-on-login path to
convert existing hashes transparently.

## 3. PATCH cannot clear optional fields to empty

`updateContact` and similar updaters treat an empty or whitespace string as "no change"
(`optionalString(value) ?? existing.field`). There is currently **no wire format to clear an optional
field** (for example, set `notes` back to null). If that becomes a product requirement, adopt
"explicit `null` clears the field" in both the API and the frontend, since `undefined` already means
"leave unchanged".
