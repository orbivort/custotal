# Changelog

All notable changes to Custotal are documented in this file.

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Releases are listed newest first, each
under a `## [<version>] - <date>` heading, and the entries within a release are grouped under the
applicable change types — `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, and `Security`. A
change type is omitted for releases that have no changes of that kind. Entries describe the effect
on people who run and use Custotal, not the internal commit history. An entry that breaks an
interface existing installations or scripts depend on is prefixed with **BREAKING**; read those
before upgrading.

## [2.4.0] - 2027-01-02

### Added

- **Optional single sign-on (OIDC)** — sign in with an external identity provider such as Keycloak
  instead of a local password. The login page gains an SSO button (label configurable, e.g.
  `Keycloak`), and Keycloak roles map to Custotal roles (Administrator / Manager / Sales Rep /
  Read-only) via the ID token's role claim, so access control stays governed by the provider.
  The API is the OIDC relying party: the browser never receives an authorization code, ID token,
  access token, or client secret. SSO is disabled unless `OIDC_ENABLED=true` and every required
  value passes validation — an incomplete, malformed, or insecure configuration (HTTP issuer URL,
  `HS*`/`none` token algorithm, `offline_access` scope) fails `pnpm check:env` before a build
  instead of crash-looping the API. SSO sessions carry an absolute lifetime cap
  (`OIDC_SESSION_MAX_HOURS`, default 8 h) that activity cannot extend. Existing password sign-in
  is unchanged, and admins can still manage SSO users' roles from **Admin → Users**. See
  `docs/self-hosting.md` for the provider setup.
- **Automation and n8n integration** — connect n8n workflows to Custotal in two directions, fully
  off by default:
  - **Inbound machine API** — n8n calls a scoped Automation API (`/api/automation/v1`) with OAuth2
    client credentials to read and create/update accounts, contacts, interactions, opportunities
    and tasks. Workspace admins create clients in **Admin → Automation**, choose an owner the
    automation acts on behalf of, pick `assigned` (owner-scoped, like a rep) or `workspace`
    (full-workspace, like a manager, with an explicit confirmation click) access mode, and grant
    the minimum `:read`/`:write` scopes — there are no delete, admin, user, import or export
    scopes. Client secrets are shown once and can be rotated with a 24 h overlap so workflows
    update without downtime; every automation write is attributed in the audit trail. Enable with
    `AUTOMATION_ENABLED=true`; `GET /api/health` then advertises `automation.enabled`.
  - **Outbound event webhooks** — Custotal delivers HMAC-signed event webhooks to n8n webhook
    endpoints when records change, with automatic retry and delivery logging visible in
    **Admin → Automation**.
  - Token TTLs, IP allow-listing policies and webhook signing are validated by `pnpm check:env`
    with the same parser the API uses at start-up. See `docs/n8n-integration.md`.

### Changed

- **Toolchain floor raised** — Node.js 24.24.0 and pnpm 11.29.2 (`.nvmrc`, Docker images and the
  toolchain check all agree). Self-hosters building the images or running from source should
  update their local toolchain; the Compose images already ship the new versions.

## [2.3.1] - 2026-12-31

### Security

- `minimatch` 11.0.10 → 11.0.31 and `@isaacs/nonrecursive-glob-match` 1.1.0 → 1.1.14 (dev-only, via
  ESLint and its TypeScript parser) — fixes compile-time CPU exhaustion in `mergeRows`
  ([GHSA-p9q2-3w37-w9wr](https://github.com/advisories/GHSA-p9q2-3w37-w9wr)), a DFA cache-eviction
  bypass that retains memory
  ([GHSA-69rp-mmxg-f33g](https://github.com/advisories/GHSA-69rp-mmxg-f33g)), a cache weight that
  ignores `optimizationLevel: 2` row expansion
  ([GHSA-x3pc-7mcg-p4r2](https://github.com/advisories/GHSA-x3pc-7mcg-p4r2)), and cache-key
  poisoning via `null`/`NaN`/`±Infinity` options
  ([GHSA-49wm-jrhm-7jr8](https://github.com/advisories/GHSA-49wm-jrhm-7jr8)) or inherited
  `defaults()`
  ([GHSA-2mvf-44v5-7m6v](https://github.com/advisories/GHSA-2mvf-44v5-7m6v)). The packages are
  reached only by the lint path and are never imported by the API or the web app at runtime.

## [2.3.0] - 2026-12-23

### Added

- **Opening an icon-only sidebar** — on a tablet-sized window the sidebar was drawn as icons only,
  with no control to open it, so a destination had to be guessed from its glyph. The chevron at its
  foot now opens the labels in place: the rail widens over the page under a scrim, focus moves into
  it, and it folds back on a destination, `Escape`, the scrim or the same chevron.
- **Mock data is stated, not implied** — when the workspace is served by the built-in mock API
  (development with `VITE_ENABLE_MOCKS=true`, or the hosted demo build, which has no backend), the
  foot of the sidebar carries a **MOCK DATA** stamp.

### Changed

- **The sidebar's fold control holds still** — it sat at the far edge of the rail, opposite the
  destination icons at its start, and moved across the rail the moment it was used. It now takes
  the icon columns' width.

### Security

- `mysql2` 3.24.4 → 3.27.0 (CLI-only, pinned by `prisma`) — fixes SQL injection under the server's
  `NO_BACKSLASH_ESCAPES` SQL mode
  ([GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9)). The package is reached
  only through the Prisma CLI's unused MySQL provider and is never imported by the API at runtime;
  this project uses PostgreSQL.

## [2.2.0] - 2026-12-06

### Added

- **Backups that schedule themselves** — an optional Compose service (`backup` profile, started with
  `pnpm docker:backup:up`) takes a full dump every `BACKUP_INTERVAL_HOURS`, verifies the archive before
  it becomes visible, prunes by `BACKUP_RETENTION_DAYS`, retries a failed cycle after
  `BACKUP_RETRY_SECONDS`, and reports unhealthy when the newest dump is older than
  `BACKUP_MAX_AGE_HOURS`. Dumps land in the host `backups/` directory, outside the Docker volume, so
  `docker compose down -v` cannot delete them. The default `pnpm docker:up` still starts four services,
  and the existing host-cron path (`pnpm docker:backup`) is unchanged.
- **`pnpm run doctor` preflight** — one read-only command that checks the toolchain versions, the
  environment file, database password strength and URL safety, the secure-cookie/public-origin
  agreement, the published port, database reachability and PostgreSQL 18+, disk headroom and the age of
  the newest backup. Every finding names the fix; `--strict` turns warnings into a release-gate failure.
- **A restore drill that produces evidence** — `pnpm drill:restore` restores a dump into a scratch
  database, compares every table's row count and one Contact record against the live database, cleans
  up after itself, and prints a sign-off row. Records live in `docs/restore-drill-log.md`; an empty
  database fails the drill because a schema-only restore proves nothing.
- **A tag-keyed upgrade and rollback runbook** — pre-upgrade gate, verification list, a rollback
  decision table (tag revert for additive migrations, restore-then-revert otherwise) and a per-release
  ledger that answers "were those migrations destructive?" before an incident.

## [2.1.0] - 2026-12-05

### Added

- **Every change leaves a record** — the workspace now keeps its own audit trail. Creating, editing,
  deleting, restoring or purging a record, moving a deal's stage, completing or reopening a task,
  linking a contact to an account, reordering stages, importing a spreadsheet, and every
  administrator and sign-in action — a successful sign-in, a refused one, a sign-out, a password
  change or reset, accepting an invitation — append one entry naming who did it, when, from which
  address, to which record, and what that record looked like before and after.
- **A record that cannot be rewritten** — an entry is written in the same database transaction as the
  change it describes, so a saved change never exists without its record, and a record that cannot be
  written stops the change from being saved. Nothing in the application can edit or delete an entry,
  and the database itself refuses to update or delete one.
- **Reviewing and exporting the trail** — the new **Audit trail** page under **Admin** lists the record
  newest first, grouped under the day it happened, and narrows it by actor, record type, action and a
  date range. A row opens to show the stored before and after side by side, with the fields that
  actually changed marked and the pair copyable as JSON. **Export CSV** or **Export JSON**
  downloads every matching entry — the whole filtered trail.
- **A complete copy you can take with you** — the new **Custody export** page under **Admin**
  downloads the whole workspace as one ZIP: every entity as a JSON file and as a CSV, a `schema.json`
  describing each table and the order to restore it in, and a manifest of what the file contains.
  Every record is included, including soft-deleted rows still in the trash, and the page shows the
  per-entity counts — and what is deliberately left out — before you download.
- **The archive proves itself** — `manifest.json` records each file's row count, byte size and
  SHA-256, and `SHA256SUMS` verifies the whole archive with `sha256sum -c`, so a copy that was
  truncated or edited in transit fails instead of passing quietly. A test exports a seeded
  workspace, wipes the database, rebuilds it from the archive alone and compares every row, so the
  file is known to be a restorable copy rather than a pile of exports.
- **Honest about its limits** — live sessions and password-reset tokens are never exported, while
  the users table is included with its bcrypt password hashes, so the archive is as sensitive as the
  database. It is documented as a custody artifact, not a backup: scheduled dumps and restore drills
  still use `pg_dump`. Exports are streamed rather than written to disk, are not added to the audit
  trail, and are capped at 4 GiB.

### Security

- `minimatch` 11.0.9 → 11.0.10 (dev-only, via ESLint and its TypeScript parser) — fixes a
  `__proto__` key in the options object being counted as weightless, so a matcher compiled from
  attacker-supplied options is filed under the same cache key as an option-less one and a later
  trusted call with that pattern can return the wrong answer
  ([GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w)). The package is reached
  only by `eslint`, `@eslint/config-array` and `@typescript-eslint/typescript-estree` on the lint
  path and is never imported by the API or the web app at runtime.

## [2.0.0] - 2026-12-04

### Added

- **BREAKING**: **One settings file for development** — the web app, the API, the database commands
  and the development containers now read the same `.env` at the project root, so their ports and
  addresses can no longer disagree and there is one file to edit instead of several. Copy the new
  `.env.example` to `.env`; the per-app env files the old layout used are no longer read.
- **Built-in development database** — `pnpm docker:db:up` starts the PostgreSQL 18 container the
  application expects, so no database server has to be installed first and the data survives a
  stop and start. The supplied template publishes it on port 5433 so it does not collide with a
  database already running on your machine; `pnpm docker:db:stop` shuts it down, and `DATABASE_URL`
  still points the app at a database you manage yourself.
- **Containerized development** — `pnpm docker:dev` runs both apps with live reload inside
  containers, so an edit is picked up without rebuilding the images, and `pnpm docker:parity` runs
  the production images with developer defaults (ports published, cookie not marked secure) so a
  build can be inspected before it ships.
- **Deal close time** — an opportunity now records the instant it entered a won or lost stage, and
  the deal page shows that date and who closed it. The win/loss report and the dashboard's
  won-this-month figure count a deal in the month it closed rather than the month it was forecast
  for, so a deal closed in March but forecast for June is counted in March. Moving between two
  closed stages keeps the original instant, and reopening the deal clears it.
- **Recover a stale edit** — a save refused because someone else changed the record first now
  returns the stored record, and the contact, account and interaction forms offer to load it or to
  save your version on top, so a concurrent edit no longer costs you the text you typed. Neither
  choice runs on its own: nothing is overwritten until you pick one.
- **Editing follows ownership** — contacts and accounts stay readable team-wide but are writable
  only by their owner, while managers and administrators may change any record and a sales rep
  cannot hand one to a colleague. Edit and Delete are no longer offered on records you may not
  change, so the app stops presenting actions the server would refuse.
- **Keyboard-navigable search** — the global search box exposes its grouped results as a list that
  the arrow keys, Enter and Escape drive without leaving the input, and the highlighted result is
  announced to screen readers, so search works without a mouse.
- **Layout that fits the screen** — pages hold a centred, readable column on wide monitors, the
  sidebar becomes an icon rail from tablet width up, list filters fold behind a button that counts
  the active ones on a phone, tables keep their name column in view while scrolling sideways,
  dialogs open edge to edge on a phone, and the pipeline's list stacks each deal instead of
  scrolling, so the app is usable on whatever device is to hand.
- **Pipeline controls that match the question** — a board wider than the screen scrolls sideways
  and softens at the edge that still holds stages, **Hide closed stages** narrows the board and the
  total beside it together, the total is set in whole currency and is the first number on the page,
  and the list view gains the stage selector, so a deal can be moved and forecast without switching
  views.
- **Empty states that say what to do next** — an empty list, report or dashboard panel now shows an
  icon, a headline and one clear action, with a quieter second path where there is one and an
  all-clear variant where nothing is wrong, so a blank screen looks intentional instead of broken.

### Changed

- **BREAKING**: **New project layout** — the API lives in `apps/api`, the web app in `apps/web`, and
  the roles, permissions and field checks the two share in `packages/contracts`. Only paths in
  commands, CI and documentation move; the running application and its API responses are
  unchanged.
- **BREAKING**: **Docker files in one place** — the Compose files, the build definition and the
  development Dockerfile moved into `docker/`. A `docker compose` command typed by hand now needs
  `-f docker/compose.yaml` and `--env-file .env.docker`; the `pnpm docker:*` shortcuts already pass
  both, so no new flags are needed. Live reload is now `pnpm docker:dev`, and the stack that runs
  production images with development settings is `pnpm docker:parity`.
- **Database settings are combined** — a database password containing `#`, `/`, `%` or `@` no
  longer breaks the connection, because it is assembled from the `POSTGRES_*` values and encoded
  instead of pasted into a URL by hand. A laptop and a container now differ only in the host name,
  and `DATABASE_URL` still overrides the derived value.

### Security

- **BREAKING**: **Default database passwords are refused** — in production the API now declines to
  start when the database password is one of the published examples (`custotal`, `postgres`,
  `password`, `changeme`, `change_me`, `secret`) instead of only warning about it, so a copied
  template value cannot reach a deployment by accident. An existing volume keeps the password it
  was created with, so change it in the database or recreate the volume.
- **Secrets cannot reach the browser** — a setting prefixed `VITE_` is baked into the browser bundle
  at build time, so `pnpm check:env` now fails when such a key is named like a credential or its
  value carries one inside a URL. It runs before `docker:build` and `docker:up`, so a secret is
  caught before it can be shipped.

## [1.0.4] - 2026-11-24

### Security

- `effect` 3.20.0 → 3.22.5 (CLI-only, pinned by `@prisma/config`) — fixes a regular expression denial
  of service in `Schema.TemplateLiteral`: a template with two or more `Schema.String` spans compiles
  to a regex with ambiguous wildcards, so match time grows cubically with input length and a single
  long non-matching string can stall the event loop
  ([GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw)). The package is reached
  only through the Prisma CLI config loader and is never imported by the API at runtime.

## [1.0.3] - 2026-11-03

### Security

- Remediate **30** dependency vulnerabilities (**8 high**, **19 moderate**, **3 low** severity):
  - `undici` 8.10.2 → 8.12.3 (dev-only, via `jsdom`) — fixes a denial of service through unhandled
    errors on excessive content-encodings
    ([GHSA-xjj6-f33q-929c](https://github.com/advisories/GHSA-xjj6-f33q-929c)), cache poisoning and
    cross-user disclosure via cross-origin redirects
    ([GHSA-4w7w-5xrc-9h26](https://github.com/advisories/GHSA-4w7w-5xrc-9h26)), a TLS certificate
    validation bypass from dropped `tls` options in `Agent`
    ([GHSA-2m5v-pch6-74hx](https://github.com/advisories/GHSA-2m5v-pch6-74hx)), a denial of service
    through TLS 1.2 certificate-changing renegotiation
    ([GHSA-qrxm-fqhp-jwvm](https://github.com/advisories/GHSA-qrxm-fqhp-jwvm)), unbounded memory in
    the EventSource parser
    ([GHSA-4qv8-2p9j-2685](https://github.com/advisories/GHSA-4qv8-2p9j-2685)), a Subresource
    Integrity bypass via non-lowercase algorithm tokens
    ([GHSA-f72v-6w45-q472](https://github.com/advisories/GHSA-f72v-6w45-q472)), unbounded automatic
    PONG buffering in the WebSocket client
    ([GHSA-9fm3-97px-rjf6](https://github.com/advisories/GHSA-9fm3-97px-rjf6)), and an unhandled
    exception in the decompress interceptor
    ([GHSA-55wc-3pg8-jfw6](https://github.com/advisories/GHSA-55wc-3pg8-jfw6))
  - `vite` 8.3.1 → 8.3.5 — fixes a bypassable `fs.existsSync()` check in `launch-editor` on Windows
    ([GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm)), omitted `%` escaping
    in `escapeCmdArgs()` on Windows
    ([GHSA-698v-4r3x-3vcv](https://github.com/advisories/GHSA-698v-4r3x-3vcv)), editor CLI flag
    misinterpretation causing arbitrary command execution
    ([GHSA-r825-w8mm-5pxw](https://github.com/advisories/GHSA-r825-w8mm-5pxw)), serving files outside
    `server.fs.allow` when project paths match system paths
    ([GHSA-rq7h-c2jc-7f22](https://github.com/advisories/GHSA-rq7h-c2jc-7f22)), exposure of the first
    four bytes of files outside `server.fs` via `?vite-wasm-instance`
    ([GHSA-vfpm-58rq-9qcg](https://github.com/advisories/GHSA-vfpm-58rq-9qcg)), and cross-origin
    script execution through Vite custom middleware
    ([GHSA-9jrq-w75r-8gcw](https://github.com/advisories/GHSA-9jrq-w75r-8gcw))
  - `zod` 4.5.4 → 4.6.7 — fixes memory exhaustion while validating oversized constrained collections
    ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5))
  - `body-parser` 2.3.0 → 2.4.0 — fixes a denial of service via trailing bytes after a compressed
    request body ([GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828))
  - `source-map-js` 1.2.1 → 1.2.2 — fixes an event-loop denial of service through indexed source-map
    section offsets
    ([GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q))
  - `nodemailer` 10.1.0 → 10.3.1 — fixes an `addressparser` weakness where a nested comment ends early
    and releases the rest of the comment as a recipient
    ([GHSA-8c8m-p3m8-cjg8](https://github.com/advisories/GHSA-8c8m-p3m8-cjg8)), a `;` inside a quoted
    string or comment ending an address group early and turning display text into a recipient
    ([GHSA-m943-m63m-w62w](https://github.com/advisories/GHSA-m943-m63m-w62w)), and a `>` inside a
    quoted local part ending an angle-addr early and delivering to a domain the header does not name
    ([GHSA-85x2-q946-cp5h](https://github.com/advisories/GHSA-85x2-q946-cp5h))
  - `@vitest/mocker` 4.1.11 → 4.1.12 (dev-only, via `vitest`) — fixes code injection via
    unauthenticated manual mock registration
    ([GHSA-qxg6-89mg-rqv8](https://github.com/advisories/GHSA-qxg6-89mg-rqv8)) and a Windows backslash
    traversal that bypasses the redirect allowlist
    ([GHSA-xp26-3454-mjgp](https://github.com/advisories/GHSA-xp26-3454-mjgp))
  - `fast-uri` 3.1.8 → 3.1.9 — fixes URI scheme spoofing via percent-encoded scheme decoding
    ([GHSA-w74x-v6f9-j3xg](https://github.com/advisories/GHSA-w74x-v6f9-j3xg)), host confusion via
    unchecked WHATWG host canonicalization
    ([GHSA-wjr9-j795-jxcr](https://github.com/advisories/GHSA-wjr9-j795-jxcr)), improper path
    equivalence in relative reference normalization
    ([GHSA-xhq7-xmqj-769h](https://github.com/advisories/GHSA-xhq7-xmqj-769h)), and scheme injection
    via an unescaped first-segment colon in suffix references
    ([GHSA-333x-w4r6-6crp](https://github.com/advisories/GHSA-333x-w4r6-6crp))
  - `ip-address` 10.7.2 → 10.7.5 — fixes `Address6` matching a zone identifier in quadratic time
    ahead of its length limit, allowing a single long string to stall the process
    ([GHSA-rxp7-6hxx-x8q5](https://github.com/advisories/GHSA-rxp7-6hxx-x8q5))
  - `postcss-selector-parser` 7.1.5 → 7.1.7 — fixes quadratic complexity in flat selector parsing
    that allows CPU exhaustion
    ([GHSA-rj75-hqrm-r3gf](https://github.com/advisories/GHSA-rj75-hqrm-r3gf))
  - `qs` 6.16.0 → 6.16.2 — fixes `qs.stringify` with `arrayFormat: 'comma'` throwing an uncaught
    `TypeError` on array elements carrying a non-callable own `toString`
    ([GHSA-6pq8-jhm2-2vcw](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw))
  - `minimatch` 10.2.6 → 11.0.4 — fixes a potential denial of service via globparts amplification
    ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249))

## [1.0.2] - 2026-09-30

### Security

- Remediate **5** dependency vulnerabilities (**2 high**, **3 moderate** severity):
  - `ip-address` 10.7.0 → 10.7.2 — fixes `isInSubnet()` and `isHostInSubnet()` comparing addresses of
    different families as though they shared one address space, which lets an allowlist check admit an
    address outside its range
    ([GHSA-j6r3-76f7-8jcv](https://github.com/advisories/GHSA-j6r3-76f7-8jcv)), and an `Address6` parse
    diagnostic that grows with the input with no length bound, allowing a single long string to stall
    the process
    ([GHSA-h3mg-xc3c-68pw](https://github.com/advisories/GHSA-h3mg-xc3c-68pw))
  - `fast-uri` 3.1.6 → 3.1.8 — fixes malformed URI authority handling: an unvalidated port in
    `serialize` that enables authority injection
    ([GHSA-qw65-cvwx-89v3](https://github.com/advisories/GHSA-qw65-cvwx-89v3)), an unclosed bracket in
    the URI authority that causes host confusion
    ([GHSA-58mr-gqgx-xq4g](https://github.com/advisories/GHSA-58mr-gqgx-xq4g)), and percent-encoded
    octets that evade host case normalization
    ([GHSA-hrr3-gc8f-f4qj](https://github.com/advisories/GHSA-hrr3-gc8f-f4qj))

## [1.0.1] - 2026-09-15

### Security

- **Email validation hardening** — an email address is now checked with a linear-time validator that
  caps the field at the RFC 5321 maximum (254 characters) before any matching, instead of a pattern
  that backtracked.

## [1.0.0] - 2026-09-13

Initial public release — Custotal is a self-hosted CRM that keeps your customer data in your
custody: one API process, one PostgreSQL database, one Compose file. It covers the working surface of
a small sales team, from customer records and interaction history to a configurable deal pipeline,
tasks, and reporting, behind email/password authentication with server-side role-based access
control.

### Added

- **Customer data** — contact and account CRUD with soft delete, primary and role links between
  contacts and accounts, server-side filtering, sorting, and pagination, and full created/modified
  audit fields.
- **Interactions** — five interaction types with channel and direction, attachable to contacts,
  accounts, and opportunities, and shown on shared reverse-chronological timelines.
- **Pipeline** — a configurable single sales pipeline with kanban drag-and-drop, stage history,
  automatic probability updates, loss reasons, and owner and stage filters.
- **Tasks** — task CRUD with complete and reopen, completion history, my/all views, filters and
  sorting, overdue highlighting, and a header badge.
- **Reports** — pipeline-by-stage and win/loss reports with summary tables, charts, and CSV export.
- **Search** — grouped global search across contacts, accounts, and opportunities.
- **CSV import** — an administrator wizard with column mapping, duplicate handling, and a dry run
  before committing.
- **Authentication and access control** — email/password sign-in, database-backed sessions with an
  eight-hour idle timeout, self-service password reset, and invitation-based onboarding. Access is
  enforced server-side through roles (admin, manager, rep) and owner-scoped visibility.
- **Recovery** — a 30-day soft-delete trash with administrator restore and purge.
- **Operations** — structured logging, `/health` probes, a documented backup and purge workflow with
  a restore runbook, and startup warnings for unsafe production configuration.
- **Self-hosting** — multi-stage, non-root Docker images for the API and the SPA, and a Compose
  stack (PostgreSQL 18, API, and nginx) with a one-shot migration service. The stack is configured
  through a single `.env.docker` file at the repository root (copy from `.env.docker.example`), and
  the root `docker:*` scripts wrap the common Compose commands with the matching `--env-file`. The
  API image ships production dependencies only, while a matching `<version>-tools` image supplies
  the Prisma CLI that migrations require. Release images are published to the GitHub Container
  Registry with SBOM and provenance attestations.
- **Development tooling** — a pnpm monorepo with a shared dependency catalog, strict TypeScript,
  Vitest test tiers (unit, integration, end-to-end, and frontend), ESLint, Prettier, and Stylelint,
  plus continuous integration with CodeQL, dependency review, and a weekly dependency audit.

### Security

- **Session handling** — sessions are database-backed and opaque: only the SHA-256 digest of the
  token is stored, while the token itself is held in an HttpOnly, SameSite cookie that is Secure in
  production, and expires after eight hours of inactivity.
- **Authentication hardening** — passwords are hashed with bcrypt, sign-in and other sensitive
  endpoints are rate limited, state-changing requests are validated against the configured origin,
  security headers are set on every response, and production logs exclude personally identifiable
  information.
- **Supply chain** — released container images are published with an SBOM and a provenance
  attestation, and the dependency-review workflow blocks newly introduced high-severity advisories
  and copyleft licenses.

[2.4.0]: https://github.com/orbivort/custotal/releases/tag/v2.4.0
[2.3.1]: https://github.com/orbivort/custotal/releases/tag/v2.3.1
[2.3.0]: https://github.com/orbivort/custotal/releases/tag/v2.3.0
[2.2.0]: https://github.com/orbivort/custotal/releases/tag/v2.2.0
[2.1.0]: https://github.com/orbivort/custotal/releases/tag/v2.1.0
[2.0.0]: https://github.com/orbivort/custotal/releases/tag/v2.0.0
[1.0.4]: https://github.com/orbivort/custotal/releases/tag/v1.0.4
[1.0.3]: https://github.com/orbivort/custotal/releases/tag/v1.0.3
[1.0.2]: https://github.com/orbivort/custotal/releases/tag/v1.0.2
[1.0.1]: https://github.com/orbivort/custotal/releases/tag/v1.0.1
[1.0.0]: https://github.com/orbivort/custotal/releases/tag/v1.0.0
