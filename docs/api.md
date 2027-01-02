# API Reference

The Custotal backend exposes a JSON REST API under `/api`. The frontend consumes exactly these
endpoints through its service modules (`apps/web/src/features/*/*Api.ts`); there is no
separate private API.

> The Express routers in `apps/api/src/routes/` are the authoritative source. This page
> summarizes paths, access levels, and cross-cutting conventions.

## Access levels

| Level  | Guard            | Who                                                        |
| ------ | ---------------- | ---------------------------------------------------------- |
| Public | none             | Anyone (health probes, the sign-in screen, stage options). |
| User   | `requireUser`    | Any signed-in user.                                        |
| Editor | `requireCanEdit` | admin, manager, or rep (viewers are read-only).            |
| Admin  | `requireAdmin`   | Administrators only.                                       |

**Owner-scoped writes.** Records that carry an owner (accounts, opportunities, tasks,
interactions) are readable team-wide but writable only by their owner: a `rep` must own the record,
while `admin` and `manager` may write any record. A write by a non-owning rep returns `403
forbidden`. Contacts inherit ownership from their creator and from the owner of each account they
are linked to, which is why the account link endpoints require edit rights on both sides.

## Conventions

- **Content type:** JSON request and response bodies.
- **Session:** an opaque token in the HttpOnly `ct_session` cookie. Clients send requests with
  credentials; the frontend uses `credentials: 'include'`. The 8-hour idle window slides on activity.
  SSO sessions additionally carry an absolute expiry (configured by `OIDC_SESSION_MAX_HOURS`, default
  8 hours) and never slide past it. Users carry `authMethod: "local" | "sso"`; `mustChangePassword`
  is always present on the wire user object.
- **SSO:** admin user payloads (`/api/admin/users` list, create, update, convert) add
  `ssoLinked: boolean` to the user shape; `false` means the SSO account has not yet linked an identity and
  its initial role can still be edited. When the deployment enables OIDC, `POST /api/auth/login`, password reset/confirm, and
  `POST /api/auth/change-password` refuse SSO accounts (`401 invalid_credentials` for login,
  `400 password_disabled` for change; reset links are never issued). The browser signs in through
  the API-owned OIDC redirect endpoints below; no OIDC token is ever returned to the SPA.
- **CSRF:** state-changing requests (`POST`, `PATCH`, `PUT`, `DELETE`) are rejected unless the
  `Origin`/`Referer` matches the request host or a `CORS_ORIGINS` entry. Requests with no such header
  (server-to-server, curl) pass through.
- **Error envelope:** every error is
  `{ "error": { "code": string, "message": string, "details"?: FieldError[], "current"?: record } }`,
  where `FieldError` is `{ "field": string, "message": string }`.
- **Concurrency:** updates send the record's `updatedAt`; a stale value returns `409 conflict` with
  the stored record in `current` — the same shape the matching `GET` returns — so the client can
  reload it or re-apply the pending change. Only stale-write conflicts carry `current`; `in_use`
  and duplicate-key conflicts do not.
- **Pagination:** list endpoints accept `page` and `pageSize` and return `{ items, total, page, … }`.
- **Rate limits:** login `5/min` per email+IP, password-reset `3/h`, OIDC login initiation
  `20/min` per IP, OIDC callback `60/min` per IP, and a general `100/min` per route. JSON endpoints
  return `429` with `Retry-After`; OIDC browser navigations redirect to
  `/login?sso_error=rate_limited` with `Retry-After`.

Common status codes: `200` OK, `201` Created, `400` validation error, `401` unauthenticated,
`403` forbidden, `404` not found, `409` conflict, `429` rate limited, `500` server error.

## Meta and health

| Method | Path                 | Level  | Purpose                                                                              |
| ------ | -------------------- | ------ | ------------------------------------------------------------------------------------ |
| GET    | `/health`            | Public | Database probe → `{ "db": "ok" }`.                                                   |
| GET    | `/api/health`        | Public | Instance identity for the sign-in screen, including `sso: { enabled, displayName }`. |
| GET    | `/api/meta`          | User   | Users and account index used by forms/filters.                                       |
| GET    | `/api/stages`        | Public | Pipeline stages for option lists.                                                    |
| POST   | `/api/stages/ensure` | User   | Idempotently ensure the default stage set exists.                                    |

## Authentication

| Method | Path                               | Level  | Purpose                                                                                                                    |
| ------ | ---------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/auth/login`                  | Public | Create a session (sets `ct_session`).                                                                                      |
| POST   | `/api/auth/logout`                 | Public | Invalidate the current session.                                                                                            |
| GET    | `/api/auth/me`                     | User   | Resolve the current user.                                                                                                  |
| POST   | `/api/auth/password-reset/request` | Public | Request a reset link (anti-enumeration).                                                                                   |
| POST   | `/api/auth/password-reset/confirm` | Public | Complete a reset with a token.                                                                                             |
| POST   | `/api/auth/invite/accept`          | Public | Accept an invitation with a token.                                                                                         |
| POST   | `/api/auth/change-password`        | User   | Change password; revokes all sessions (local accounts only).                                                               |
| GET    | `/api/auth/oidc/login`             | Public | Begin SSO: sets the short-lived `ct_oidc_tx` cookie and redirects to the provider (302).                                   |
| GET    | `/api/auth/oidc/callback`          | Public | Fixed OIDC callback: consumes the flow, validates the ID token, links/maps, sets `ct_session`, redirects to the app (302). |

SSO endpoints exist only when `OIDC_ENABLED=true`; otherwise they return `404`. `GET
/api/auth/oidc/login` accepts an optional same-origin relative `returnTo`. Failed SSO redirects to
`<APP_PUBLIC_URL>/login?sso_error=<code>&returnTo=<safe>` where `code` is one of `cancelled`,
`not_authorized`, `unavailable`, `rate_limited`, or `failed`; an optional `ref` is the request
correlation id. OIDC responses are `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.

## Contacts

All routes require **User**; writes require **Editor**.

| Method | Path                       | Purpose                                                  |
| ------ | -------------------------- | -------------------------------------------------------- |
| GET    | `/api/contacts`            | List with search, owner/letter filters, and paging.      |
| GET    | `/api/contacts/:id`        | Fetch one contact.                                       |
| POST   | `/api/contacts`            | Create.                                                  |
| PATCH  | `/api/contacts/:id`        | Update (expects `updatedAt`).                            |
| DELETE | `/api/contacts/:id`        | Soft delete.                                             |
| GET    | `/api/contacts/:id/export` | Single-record JSON export (data-subject request helper). |

List query parameters include `q`, `owner`, `letter`, `sort`, `page`, and `pageSize`; see
`contact-routes.ts` for the authoritative set.

Writes (`POST`, `PATCH`, `DELETE`) require **Editor** _and_ ownership: a `rep` may modify a contact
they created or one linked to an account they own; otherwise the call returns `403 forbidden`.
Reads stay team-wide.

## Accounts

All routes require **User**; writes require **Editor**.

| Method | Path                                 | Purpose                                     |
| ------ | ------------------------------------ | ------------------------------------------- |
| GET    | `/api/accounts`                      | List with search, owner/letter, and paging. |
| GET    | `/api/accounts/:id`                  | Fetch one account.                          |
| POST   | `/api/accounts`                      | Create.                                     |
| PATCH  | `/api/accounts/:id`                  | Update (expects `updatedAt`).               |
| DELETE | `/api/accounts/:id`                  | Soft delete.                                |
| POST   | `/api/accounts/:id/links`            | Link a contact (primary + role).            |
| DELETE | `/api/accounts/:id/links/:contactId` | Remove a contact link (record preserved).   |

A `rep` may only modify, relink or delete an account whose `ownerId` is their own; otherwise the call
returns `403 forbidden`. A rep may create an account only for themselves and cannot reassign
ownership to another user. The link endpoints require edit rights on the account **and** on the
contact, so a rep cannot attach a colleague's contact to gain access to it.

## Interactions

All routes require **User**; writes require **Editor**.

| Method | Path                    | Purpose                                                      |
| ------ | ----------------------- | ------------------------------------------------------------ |
| GET    | `/api/interactions`     | Timeline for a `contactId`, `accountId`, or `opportunityId`. |
| POST   | `/api/interactions`     | Create.                                                      |
| PATCH  | `/api/interactions/:id` | Update (author/manager/admin scoping applies).               |
| DELETE | `/api/interactions/:id` | Soft delete.                                                 |

A log that only names a `contactId` inherits that contact's primary account, so the same entry
appears on the contact, account and (when supplied) opportunity timelines. An explicit `accountId`
always wins; when no link is flagged primary the first link is used, and a contact with no account
link leaves `accountId` empty.

## Opportunities (pipeline)

All routes require **User**; writes require **Editor**.

| Method | Path                           | Purpose                                              |
| ------ | ------------------------------ | ---------------------------------------------------- |
| GET    | `/api/opportunities`           | List (owner/stage filters, paging).                  |
| GET    | `/api/opportunities/:id`       | Fetch one opportunity.                               |
| POST   | `/api/opportunities`           | Create.                                              |
| PATCH  | `/api/opportunities/:id`       | Update (expects `updatedAt`).                        |
| DELETE | `/api/opportunities/:id`       | Soft delete.                                         |
| POST   | `/api/opportunities/:id/stage` | Move stage; records history and updates probability. |

Every opportunity carries `closedAt` (ISO-8601 instant) and `closedBy` (user uuid) once it
enters a `won` or `lost` stage; both are omitted while the deal is open. They are written by the
server inside the same transaction as the stage change — the client cannot set them through
`POST`/`PATCH`. Moving between two closed stages keeps the original instant; reopening the deal
clears both fields. `expectedCloseDate` remains the forecast and is not affected.

## Tasks

All routes require **User**; writes require **Editor**.

| Method | Path                         | Purpose                                  |
| ------ | ---------------------------- | ---------------------------------------- |
| GET    | `/api/tasks/summary`         | Counts for the header badge.             |
| GET    | `/api/tasks`                 | List (my/all, filters, sorting, paging). |
| POST   | `/api/tasks`                 | Create.                                  |
| PATCH  | `/api/tasks/:id`             | Update (expects `updatedAt`).            |
| DELETE | `/api/tasks/:id`             | Soft delete.                             |
| POST   | `/api/tasks/:id/complete`    | Complete (records completed-at/by).      |
| POST   | `/api/tasks/:id/reopen`      | Reopen.                                  |
| GET    | `/api/tasks/:id/completions` | Completion history.                      |

## Reports

Require **User**; results are owner-scoped for representatives.

| Method | Path                    | Purpose                                            |
| ------ | ----------------------- | -------------------------------------------------- |
| GET    | `/api/reports/pipeline` | Pipeline-by-stage: counts, totals, weighted value. |
| GET    | `/api/reports/winloss`  | Win/loss totals including loss reasons.            |

Both accept optional `owner`, `from` and `to` (date-only `YYYY-MM-DD`, inclusive). They filter on
different dates because they answer different questions: the pipeline report forecasts on
`expectedCloseDate`, while the win/loss report periodises realised outcomes on `closedAt` — a deal
closed in March but forecast for June is reported in March. Omitting `from`/`to` returns all closed
deals, including rows that predate `closedAt` and therefore have no recorded close instant.

## Search

| Method | Path          | Level | Purpose                                                         |
| ------ | ------------- | ----- | --------------------------------------------------------------- |
| GET    | `/api/search` | User  | Grouped global search across contacts, accounts, opportunities. |

## Admin

All routes require **Admin** (anonymous callers get `401`; signed-in non-admins get `403`).

### Users

| Method | Path                                  | Purpose                                                                                                                                                                                                                                  |
| ------ | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/admin/users`                    | List users, each with `ssoLinked` (`true` once an SSO account is bound to an identity).                                                                                                                                                  |
| POST   | `/api/admin/users`                    | Create a user (`ssoLinked: false`). Local accounts get an invitation/temporary password; `authMethod: "sso"` creates a passwordless SSO account when SSO is enabled.                                                                     |
| PATCH  | `/api/admin/users/:id`                | Update role, name, or status. Role edits are allowed for pending SSO accounts but rejected (`400`, field `role`) once linked to an external identity.                                                                                    |
| POST   | `/api/admin/users/:id/convert-to-sso` | One-way conversion of a local account to SSO; clears password/reset tokens/sessions and audits the change. Cannot convert the signed-in administrator; returns `400 sso_disabled` when SSO is off or `400 sso_linked` if already linked. |
| DELETE | `/api/admin/users/:id`                | Remove a user (cascades external identity and sessions).                                                                                                                                                                                 |

### Pipeline stages

| Method | Path                        | Purpose                                        |
| ------ | --------------------------- | ---------------------------------------------- |
| POST   | `/api/admin/stages`         | Create a stage.                                |
| PATCH  | `/api/admin/stages/:id`     | Rename or edit a stage.                        |
| DELETE | `/api/admin/stages/:id`     | Delete a stage (blocked with `409` if in use). |
| POST   | `/api/admin/stages/reorder` | Reorder stages (`{ orderedIds }`).             |

### Trash and recovery

| Method | Path                                    | Purpose                     |
| ------ | --------------------------------------- | --------------------------- |
| GET    | `/api/admin/trash`                      | List soft-deleted records.  |
| POST   | `/api/admin/trash/{entity}/:id/restore` | Restore a record.           |
| DELETE | `/api/admin/trash/{entity}/:id`         | Permanently purge a record. |

`{entity}` is one of `contacts`, `accounts`, `opportunities`, `tasks`, `interactions`.

### Audit trail

| Method | Path                      | Purpose                                       |
| ------ | ------------------------- | --------------------------------------------- |
| GET    | `/api/admin/audit`        | Filtered, paginated trail, newest first.      |
| GET    | `/api/admin/audit/export` | Download the _filtered_ trail as CSV or JSON. |

Both accept `actorId`, `entity`, `action`, `from`, `to`. The list also accepts `page` (default `1`)
and `pageSize` (default `25`, maximum `100`); the export ignores pagination and streams every
matching row.

- `entity` must be one of `account`, `contact`, `interaction`, `opportunity`, `task`, `stage`,
  `user`, `import`, `auth`, `system`; `action` must be one of the values in
  `packages/contracts/src/validation.ts`. An unknown value, an unparsable date, or
  `format` other than `csv`/`json` is a `400` naming the query parameter.
- `from` is inclusive, `to` is inclusive. A date-only `to` (`2026-03-31`) means the whole day
  (exclusive bound on the next midnight); a full date-time is applied literally.
- The list returns
  `{ items, total, page, pageSize }`; each item is an `AuditEvent` from
  `@custotal/contracts/domain`.
- `before`/`after` are the serialized record (the same DTO the API returns), not raw rows:
  `passwordHash` and token digests never appear. Auth and system events have no snapshot.
- CSV columns, in order: `timestamp, actorName, actorEmail, actorId, action, entity, entityId,
requestId, ip, before, after`. Cells are RFC 4180 quoted; a cell starting with `=`, `+`, `-`, `@`,
  tab or carriage return is prefixed with `'` so a spreadsheet cannot execute it. The response
  carries `Content-Disposition: attachment; filename="custotal-audit-<timestamp>.<format>"`.
- Reads and exports are not themselves audited.

### Custody export

All routes require **Admin**.

| Method | Path                        | Purpose                                                |
| ------ | --------------------------- | ------------------------------------------------------ |
| GET    | `/api/admin/export`         | Preview: per-entity row counts and the exclusion list. |
| GET    | `/api/admin/export/archive` | Stream the whole workspace as a ZIP archive.           |

The preview returns a `CustodyExportSummary` from `@custotal/contracts/domain`:
`{ formatVersion, custotalVersion, generatedAt, entities, excluded, totals }`. Each entity carries
`{ key, table, label, rows, deletedRows, restoreOrder }`. Counts are a snapshot taken at request
time and include soft-deleted rows; `deletedRows` says how many of them there are.

The archive response carries `Content-Type: application/zip`,
`Content-Disposition: attachment; filename="custotal-custody-<timestamp>-v1.zip"` and
`Cache-Control: no-store`. There is no `Content-Length`: the ZIP is streamed and chunked.

Archive layout, in write order:

| Entry                 | Contents                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `schema.json`         | Format version, table definitions, column types, restore order.                                                     |
| `entities/<key>.json` | Authoritative copy: ISO-8601 UTC timestamps, `YYYY-MM-DD` date-only columns, JSON columns inline, `null` preserved. |
| `entities/<key>.csv`  | Spreadsheet copy, RFC 4180, same formula guard as the audit export. Not byte-faithful; never used for a restore.    |
| `manifest.json`       | `CustodyExportManifest`: counts, byte sizes and SHA-256 of every entry above.                                       |
| `SHA256SUMS`          | One `<sha256>  <path>` line per file, including `manifest.json`; verifies with `sha256sum -c`.                      |

- Entities, in restore order: `Stage`, `User`, `Account`, `Contact`, `ContactAccountLink`,
  `Opportunity`, `Task`, `TaskCompletion`, `Interaction`, `StageHistory`, `ImportMappingTemplate`,
  `AuditEvent`. JSON is emitted for every entity, so the archive can be replayed without guessing
  foreign-key order.
- `Session` and `PasswordResetToken` are excluded: they are live credentials, not customer data.
  `User` **is** included with its `passwordHash`, so the archive must be handled like a database
  dump.
- `SHA256SUMS` covers `manifest.json` but the manifest cannot contain its own hash; it lists every
  other entry. Both hashes describe the uncompressed bytes.
- The archive is not written to disk on the server and the export itself is not audited; a single
  structured log line (`custody_export`) records actor, entity/row counts, bytes and duration, never
  row contents.
- The supported archive dialect is 32-bit ZIP without ZIP64. Exceeding 4 GiB produces
  `400 export_too_large` before the first byte, or an incomplete ZIP (missing central directory,
  therefore failing checksum verification) if the limit is hit mid-stream. For a full backup, use
  `pg_dump`; this archive is the exit artifact.

## CSV import

All routes require **Admin**. `/api/import/*` accepts request bodies up to 12 MB.

| Method | Path                        | Purpose                                              |
| ------ | --------------------------- | ---------------------------------------------------- |
| GET    | `/api/import/templates`     | List saved mapping templates (`?entity=`).           |
| POST   | `/api/import/templates`     | Save a mapping template.                             |
| DELETE | `/api/import/templates/:id` | Delete a template.                                   |
| POST   | `/api/import/dry-run`       | Validate rows and report duplicates without writing. |
| POST   | `/api/import/commit`        | Commit the import with a duplicate policy.           |

## Automation API (n8n)

Machine-to-machine API for the parent platform's n8n workflows, mounted at
`/api/automation` **only** when `AUTOMATION_ENABLED=true`; otherwise every route 404s.
Full setup guide: `docs/n8n-integration.md`.

### Authentication

- `POST /api/automation/oauth/token` — OAuth2 client-credentials exchange
  (`grant_type=client_credentials`, HTTP Basic `clientId:clientSecret`). Returns
  `{ access_token, token_type: "Bearer", expires_in }`. No refresh tokens: clients
  re-authenticate per workflow run. The secret is the only credential and is never
  returned again after creation/rotation.
- All other routes require `Authorization: Bearer <access_token>` issued to an
  **active** client; revoked clients get `401` immediately.
- Browser-originated calls are refused: `Sec-Fetch-Site: same-origin`, `Origin` or
  `Referer` headers, or cookies produce `403 automation_forbidden` regardless of
  token validity.

### Scopes and access modes

Clients carry an explicit scope list (validated per route; missing scope is `403
automation_scope`) and an access mode:

- `assigned` — the client sees and writes only records owned by its configured
  owner (the same scoping a `rep` gets in the UI).
- `workspace` — full read/write across the workspace (the same surface a
  `manager` gets). Creating or switching to `workspace` requires
  `confirmWorkspace: true` in the admin payload, otherwise `400
workspace_confirmation_required`.

Scopes: `meta:read`, plus `accounts|contacts|opportunities|tasks|interactions` each
with `:read` and `:write`. There are **no** delete, admin, user, import or export
scopes: the automation surface is create/read/update only.

### Endpoints

| Method | Path                                         | Scope                 | Purpose                                                                   |
| ------ | -------------------------------------------- | --------------------- | ------------------------------------------------------------------------- |
| GET    | `/api/automation/v1/meta`                    | `meta:read`           | Pipeline stages and record owners.                                        |
| GET    | `/api/automation/v1/{resource}`              | `<resource>:read`     | Paginated list.                                                           |
| GET    | `/api/automation/v1/{resource}/:id`          | `<resource>:read`     | Single record (same DTO as the interactive API).                          |
| POST   | `/api/automation/v1/{resource}`              | `<resource>:write`    | Create (`201`).                                                           |
| PATCH  | `/api/automation/v1/{resource}/:id`          | `<resource>:write`    | Partial update.                                                           |
| POST   | `/api/automation/v1/opportunities/:id/stage` | `opportunities:write` | Stage move / win / loss (`toStageId`, `probabilityChoice`, `lossReason`). |
| POST   | `/api/automation/v1/tasks/:id/complete`      | `tasks:write`         | Complete a task.                                                          |
| POST   | `/api/automation/v1/tasks/:id/reopen`        | `tasks:write`         | Reopen a task.                                                            |

`{resource}` is one of `accounts`, `contacts`, `opportunities`, `tasks`,
`interactions`. Write bodies are field-allowlisted per resource (see
`AUTOMATION_WRITE_FIELDS` in `@custotal/contracts/automation`); unknown fields are a
`400` naming the field, never silently dropped.

### Writes: conflicts and idempotency

- Every write accepts an `Idempotency-Key` header (1–128 chars). Replays of the
  same key with a byte-identical request return the original result with
  `Idempotent-Replayed: true`; the same key with a different request is `409`.
  The key is stored with the audit row, so deduplication is atomic with the write.
- Stale concurrent updates return `409` like the interactive API (`assertNoConflict`).
- Validation and ownership failures use the standard error envelope
  (`{ error: { code, message, details? } }`).

### Event webhooks (outbound)

When `AUTOMATION_WEBHOOK_KEYS` and `AUTOMATION_WEBHOOK_ALLOWED_ORIGINS` are
configured, domain changes emit events (`account.created` … `interaction.updated`,
see `AUTOMATION_EVENT_TYPES`) to registered n8n webhook endpoints.

- Bodies are content-free notifications: `{ id, type, occurredAt, resource: { type, id } }`.
  Fetch the record via the read API; nothing sensitive travels in the webhook.
- Deliveries are signed: `X-Custotal-Signature: t=<timestamp>,v1=<base64url HMAC-SHA256>`, where the
  MAC input is `v1.<eventId>.<timestamp>.<sha256hex(body)>` and the key is the webhook's signing
  secret. Headers `X-Custotal-Event-Id`, `X-Custotal-Timestamp` and `X-Custotal-Key-Id` carry the
  remaining verification inputs. Verification snippet in `docs/n8n-integration.md`.
- Retries use exponential backoff; after the final failure a delivery is marked
  `dead` and can be retried by an admin. Destinations are pinned to the
  operator-configured HTTPS origins (and optional CIDR allowlist) at send time;
  redirects are never followed and private/loopback/metadata IPs are refused.

### Admin management (Admin role, interactive session)

| Method | Path                                                       | Purpose                                                     |
| ------ | ---------------------------------------------------------- | ----------------------------------------------------------- |
| GET    | `/api/admin/automation/clients`                            | List machine clients (no secrets).                          |
| POST   | `/api/admin/automation/clients`                            | Create a client; `clientSecret` returned exactly once.      |
| PATCH  | `/api/admin/automation/clients/:id`                        | Rename, change access mode or scopes.                       |
| POST   | `/api/admin/automation/clients/:id/rotate-secret`          | New secret (24 h overlap with the previous one).            |
| POST   | `/api/admin/automation/clients/:id/revoke`                 | Revoke; tokens die immediately, audit keeps attribution.    |
| GET    | `/api/admin/automation/webhooks`                           | List webhooks (no signing secrets).                         |
| POST   | `/api/admin/automation/webhooks`                           | Register an HTTPS n8n endpoint; `signingSecret` shown once. |
| PATCH  | `/api/admin/automation/webhooks/:id`                       | Rename, change URL or subscribed events.                    |
| POST   | `/api/admin/automation/webhooks/:id/rotate-secret`         | Rotate the signing secret.                                  |
| POST   | `/api/admin/automation/webhooks/:id/{pause,resume,revoke}` | Pause, resume or revoke delivery.                           |
| GET    | `/api/admin/automation/deliveries`                         | Recent deliveries (`?webhookId=`, `?status=`).              |
| POST   | `/api/admin/automation/deliveries/:id/retry`               | Re-enqueue a `dead` delivery.                               |

Every admin mutation is audited with `automation_client`/`automation_webhook`
entities; automation-driven record writes are attributed in the audit trail to the
client (`actorType: "automation"`, `credentialId` = token id) acting on behalf of
its owner.
