import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The workspace root holds the single development env file (`.env`), shared with
// the API, the Prisma CLI and `pnpm docker:dev` — see /.env.example. Both the
// config-time loader below and Vite's own `envDir` must point at it: if they
// disagree, the dev proxy target is read from one file while the values exposed
// to the client come from another.
const envDir = fileURLToPath(new URL('../..', import.meta.url));

// The workspace root manifest is the single source of truth for the app version
// (the same file the API's /api/health payload reads). It is read at config time
// and injected into index.html so the <title> can never drift from a release,
// and defined as `__APP_VERSION__` for the modules that cannot read the manifest
// at runtime — the MSW /api/health handler behind mock mode.
const { version: appVersion } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'),
) as { version: string };

// Replaces the __APP_VERSION__ placeholder in index.html. A non-percent token is
// used deliberately: Vite's built-in HTML env replacement owns /%VAR%/ syntax.
function appVersionPlugin(): Plugin {
  return {
    name: 'custotal:app-version',
    transformIndexHtml: {
      order: 'pre',
      handler: (html) => html.replaceAll('__APP_VERSION__', appVersion),
    },
  };
}

// Deployment sub-path the bundle is served from. A root deployment (the
// Cloudflare Pages demo, a custom domain, the self-hosted container) leaves
// VITE_BASE_PATH unset and stays at "/"; a host that serves the app under a path
// reports that prefix instead (e.g. "/custotal" for a GitHub Pages project
// site). Vite accepts only "/" or a value that both starts and ends with "/", so
// the normalisation lives here instead of in every consumer of
// import.meta.env.BASE_URL.
function resolveBasePath(raw: string | undefined): string {
  const value = (raw ?? '').trim();
  if (value === '' || value === '/') return '/';
  // An absolute URL (e.g. a CDN origin) is already well-formed: pass it through.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;
  return `/${value.replace(/^\/+/, '').replace(/\/+$/, '')}/`;
}

export default defineConfig(({ mode }) => {
  // Dev-only transport for real API traffic. When the app is not running with
  // MSW (VITE_ENABLE_MOCKS=true), relative /api/* requests are forwarded to the
  // backend. Keeping requests same-origin means the HttpOnly ct_session cookie
  // flows without CORS/SameSite edge cases. Requests made against an absolute
  // VITE_API_BASE_URL (cross-origin deployments) bypass this proxy entirely.
  const viteEnv = loadEnv(mode, envDir, '');
  const proxyTarget =
    viteEnv.VITE_API_PROXY_TARGET || viteEnv.VITE_API_BASE_URL || 'http://localhost:4000';

  return {
    base: resolveBasePath(viteEnv.VITE_BASE_PATH),

    // Reads `.env` from the workspace root instead of apps/web. Only VITE_-prefixed
    // keys are inlined into the bundle (the default `envPrefix`); everything else
    // in that file belongs to the API and stays out of the client.
    envDir,

    // Statically inlined wherever it is referenced. Point-query modules (the
    // mock /api/health handler) get the release version from here rather than a
    // hand-maintained literal, which is how the imprint drifted before.
    define: { __APP_VERSION__: JSON.stringify(appVersion) },

    plugins: [appVersionPlugin(), react(), tailwindcss()],

    server: {
      // Bind to 0.0.0.0 so the dev server is reachable from Docker and remote hosts.
      host: '0.0.0.0',
      port: 5173,
      proxy: {
        '/api': {
          target: proxyTarget,
          changeOrigin: true,
        },
      },
      warmup: {
        // Pre-transform the entry (and everything it eagerly imports through App.tsx)
        // at server start so the first page load doesn't pay a transform waterfall.
        clientFiles: ['./src/main.tsx'],
      },
    },

    build: {
      rolldownOptions: {
        output: {
          // Vite 8 uses Rolldown: manualChunks (Rollup API) is deprecated in favour of
          // output.codeSplitting.groups. Two groups, not one: React + react-dom +
          // scheduler is the large, stable pair every route needs, while react-router
          // moves with routing features. Kept apart, each chunk stays under Vite's
          // 500 kB warning threshold (a single combined group was not) and a router
          // upgrade only invalidates the smaller chunk.
          codeSplitting: {
            groups: [
              {
                name: 'react-vendor',
                test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
                priority: 10,
              },
              {
                name: 'router-vendor',
                test: /node_modules[\\/]react-router[\\/]/,
                priority: 9,
              },
            ],
          },
        },
      },
    },
  };
});
