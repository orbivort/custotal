# Frontend ↔ Backend API Integration

This document explains how the Custotal frontend talks to its data source,
how to switch between **real API** and **mock data (MSW)**, and how to extend
the integration without scattering requests across components.

## Data flow

The request path — page → service module → HTTP client → real or mock transport — is
diagrammed once, in [Architecture → Data flow](../../../docs/architecture.md#data-flow). This
document covers only what is specific to the toggle and to mock/real parity.

- **Service modules are the only place that imports the `api` client or writes
  endpoint paths.** No page or shared component should contain a `/api/...`
  string or call `api.get(...)` directly.
- Components read data through the shared hooks in `src/lib/hooks.ts`
  (`useQuery` for reads, `useMutation` for submissions) and render the shared
  `Feedback` components (`LoadingBlock`, `ErrorBanner`, `EmptyState`) plus
  `useToast` for action results.
- Domain/DTO types come from `@custotal/contracts/domain`; every service module
  returns those shared types.

## Data source toggle (`VITE_ENABLE_MOCKS`)

| Value                            | Behavior                                                                  |
| -------------------------------- | ------------------------------------------------------------------------- |
| unset (default)                  | **Real API.** Requests go to the same origin (dev proxy / deployed host). |
| `true`                           | MSW intercepts `/api/*` in the Vite dev server only.                      |
| anything else / production build | MSW never boots — the opt-in demo build is the one exception (see below). |

Set it for local mock-driven work in the workspace-root `.env`:

```dotenv
VITE_ENABLE_MOCKS=true
```

MSW is **excluded from production builds**. `src/main.tsx` gates the MSW boot
behind `if (import.meta.env.DEV || import.meta.env.MODE === 'demo')`. Vite
replaces both operands with literals at build time, so in a production build the
condition folds to `false` and the block — with the entire mock module graph — is
eliminated.

### Demo build (`pnpm build:demo`)

The one build where MSW _is_ expected to boot is the **demo build**
(`vite build --mode demo`), which `.github/workflows/pages.yml` publishes to
GitHub Pages. That site is static and has no backend behind it, so it serves the
seeded demo workspace and the sign-in form arrives prefilled with the demo
administrator.

`VITE_ENABLE_MOCKS` is deliberately **not** consulted there — the mode is the
switch — so a demo build cannot be published as a site whose only data source was
silently tree-shaken away. The Pages workflow asserts the mock dataset is present
before deploying; the inverse assertion (that `pnpm build` leaves it out) is in
[Validation](#validation).

## Environment variables

| Variable                | Default                 | Purpose                                                            |
| ----------------------- | ----------------------- | ------------------------------------------------------------------ |
| `VITE_ENABLE_MOCKS`     | unset → off             | Opt into Mock Service Worker in development only.                  |
| `VITE_API_BASE_URL`     | empty                   | Absolute backend origin for cross-origin deployments.              |
| `VITE_API_PROXY_TARGET` | `http://localhost:4000` | Dev-proxy target override (rarely needed).                         |
| `VITE_BASE_PATH`        | `/`                     | Sub-path the bundle is served from (build only, e.g. `/custotal`). |

All variables are parsed once in `src/config/env.ts` (`env.apiBaseUrl`,
`env.mocksEnabled`) and read from there everywhere.

Copy `.env.example` to `.env` at the workspace root to experiment. Vite reads it
through `envDir` in `vite.config.ts`; only `VITE_`-prefixed keys reach the browser,
and `pnpm check:env` enforces that none of them looks like a credential.

## Base URL strategy

- **Default (recommended): same origin.** `VITE_API_BASE_URL` is empty, so the
  client calls relative `/api/...` paths.
  - **Development:** `vite.config.ts` proxies `/api` to the backend
    (`http://localhost:4000` by default). Requests stay same-origin, so the
    `ct_session` HttpOnly cookie flows without CORS or SameSite edge cases.
  - **Production/staging:** deploy the SPA and API behind one origin (e.g. an
    nginx reverse proxy), exactly as the backend CORS comment assumes.
- **Cross-origin deployments:** set `VITE_API_BASE_URL` to the API origin
  (e.g. `https://api.custotal.example`). The client always sends
  `credentials: 'include'`, so the session cookie is attached to cross-origin
  requests; the backend must list that origin in its `CORS_ORIGINS` allow-list
  (`Access-Control-Allow-Credentials: true`).
- When mocks are enabled, the base URL is forced to `''` so MSW handlers
  (which match relative `/api/*` paths) keep intercepting traffic.

## Authentication notes

- Login stores a session in the **HttpOnly `ct_session` cookie**; the client
  never sees the token.
- The HTTP client always sends `credentials: 'include'` (harmless for
  same-origin, required for cross-origin) and sends the JSON content-type by
  default.
- Network failures (server down / CORS / offline) reject with
  `ApiError('unreachable', …)`; the login screen special-cases this code to
  show retry guidance.
- Every API error decodes to the backend envelope
  `{ error: { code, message, details? } }` via `ApiError`. Pages surface
  `error.message`; forms can map `error.details` to field errors.
- When a failure carries **no** envelope (e.g. a reverse proxy's bare 502),
  `ApiError.message` is filled with readable copy for the status from
  `src/lib/httpErrors.ts` (`describeHttpStatus`) instead of a raw code like
  `Request failed (502)`. The numeric status stays on `ApiError.status` for
  logging and branching; the route error boundary reuses the same helper.

## Service layer conventions

Each domain owns a module in its feature folder:

```
features/auth/authApi.ts                      /api/auth/*, /api/health
features/meta/metaApi.ts                      /api/meta, /api/stages
features/contacts/contactsApi.ts              /api/contacts*
features/accounts/accountsApi.ts              /api/accounts*
features/interactions/interactionsApi.ts      /api/interactions*
features/pipeline/opportunitiesApi.ts         /api/opportunities*
features/tasks/tasksApi.ts                    /api/tasks*
features/reports/reportsApi.ts                /api/reports/*
features/search/searchApi.ts                  /api/search
features/admin/adminApi.ts                    /api/admin/* (users, stages, trash)
features/admin/importWizard/importApi.ts      /api/import/*
```

To add an endpoint:

1. Add the function to the matching `*Api.ts` (typed request/response, uses the
   shared client). Keep path building — including query strings via
   `toQueryString` from `src/lib/api.ts` — inside the module.
2. Add or reuse the shared DTO in `@custotal/contracts/domain` if it is a new
   payload shape; the contract file is the only type source.
3. Call the function from the component through `useQuery`/`useMutation`, never
   `api` directly.

### Mock/real parity

MSW handlers mirror the real backend contract, path for path — including
pipeline-stage administration, which lives at `/api/admin/stages*`. Keep the two
in sync whenever the backend contract changes: update the service module **and**
the matching handler under `src/mocks/handlers/`.

## Error handling, loading states, and data fetching

- `useQuery<T>(fetcher, deps)` — mount-time fetch, loading/error/data/refetch.
- `useMutation` — stable `run` for submissions with `loading`, `error`, and
  `reset`. Pages disable submit buttons while `loading` and show errors through
  the shared banner/toast.
- List pages keep `URLSearchParams`-free filter objects; the service layer
  serializes them with `toQueryString`, skipping empty values.
- After a successful mutation, call the same `refresh`/`load`/`onSaved` path the
  UI used before, so mock and real behavior are identical.

## Architecture decisions (summary)

- **Env-gated data source.** Real API is the default; MSW is a dev-only opt-in
  (`VITE_ENABLE_MOCKS=true`). This makes "backend-ready" the path of least
  resistance while preserving a local mock workflow.
- **Same-origin transport + base-URL escape hatch.** The Vite dev proxy keeps
  cookie auth simple and mirrors the production same-origin deployment. The
  base-URL override covers cross-origin environments without changing app code.
- **In-house data hooks instead of a data-fetching library.** The existing
  `useQuery` is small and dependency-free; adding `useMutation` keeps the
  bundle lean for a codebase this size (no react-query/tanstack dependency).
- **MSW excluded from production, explicit in the demo.** Gating on the
  statically-replaced `import.meta.env.DEV` / `MODE` literals lets the bundler
  drop the mock graph from production builds, while the opt-in `demo` build mode
  keeps the backend-free GitHub Pages site working. Both directions are asserted
  with a mock-dataset marker, so neither can regress silently.

## Validation

After touching TypeScript in the frontend, run:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm --filter @custotal/web build
```

Then confirm the mock code was not bundled, using the marker in
`src/mocks/db/store.ts` (`custotal-db-v<version>-<currency>`). Match it by prefix,
so a dataset version bump does not break the check:

```bash
findstr /S /M /R /C:"custotal-db-v[0-9]*-" apps\web\dist   # Windows
grep -rlE "custotal-db-v[0-9]+-" apps/web/dist             # POSIX
```

No matches means the production bundle is MSW-free. The demo build
(`pnpm build:demo`) is the opposite case and must match, because that bundle has
no backend to fall back on. To exercise the real API locally, start both dev
servers with `pnpm dev` (or the API alone with `pnpm --filter @custotal/api dev`);
to exercise mocks, create a root `.env` with `VITE_ENABLE_MOCKS=true` and start
`pnpm dev`.
