// Frontend unit/component tests (jsdom + Testing Library).
//
// Kept in a dedicated vitest.config.ts so test concerns stay separate from the
// build config in vite.config.ts. Only the React plugin is needed here: Vitest
// does not transform CSS unless `css.include` opts in (the v5 default is
// `{ include: [] }`), so the Tailwind plugin is unnecessary at test time.
//
// The coverage block below applies when THIS package's scripts run it
// (`pnpm --filter @custotal/web test:coverage`). A `--project frontend` run
// from the workspace root is reported through the root block instead — see
// vitest.config.ts for why the two cannot share one pattern.
//
// CI therefore runs the ROOT script (`pnpm test:frontend:coverage`), not this
// package's: paths here are package-relative, so the lcov would say
// `SF:src/App.tsx` and Codecov would look for that file at the repository root.
// The root run emits `SF:apps/web/src/App.tsx`, which is what codecov.yml's
// `frontend` flag expects.
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    name: 'frontend',
    environment: 'jsdom',
    // Scope discovery explicitly: the only default excludes are node_modules
    // and .git, so an unscoped include can sweep up dist/ output.
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
    // Mock call history is cleared before every test — that is Vitest 5's
    // default (`clearMocks: true`), so it is not repeated here. Implementations
    // survive, so per-test mockResolvedValue/mockImplementation calls are
    // unaffected; only calls recorded in a setup file or beforeAll would be.
    //
    // Tests must exercise the documented defaults, not the developer's local
    // .env settings (e.g. VITE_DEFAULT_CURRENCY=EUR, VITE_ENABLE_MOCKS=true).
    // Empty values here keep resolveDefaultCurrency() on its USD fallback and
    // keep mocks — and therefore the login prefill — off, deterministically.
    env: { VITE_DEFAULT_CURRENCY: '', VITE_ENABLE_MOCKS: '' },
    coverage: {
      // `include` is what brings unimported files into the report, so it is
      // scoped to this package's `src/` (relative to this project root).
      include: ['src/**/*.{ts,tsx}'],
      // Vitest 5 ships no default coverage excludes, so the non-source files
      // are named explicitly. `src/**` cannot reach node_modules or dist, so
      // those do not need repeating here.
      exclude: [
        '**/*.d.ts',
        '**/*.{test,spec}.{ts,tsx}',
        // Test bootstrap, not application code.
        '**/src/test/**',
        '**/src/mocks/**',
      ],
      // `lcov` produces coverage/lcov.info, the format Codecov ingests in CI
      // (see .github/workflows/ci.yml).
      reporter: ['text', 'html', 'lcov'],
      // Fail the run when coverage drops below the agreed floor.
      thresholds: {
        lines: 85,
        functions: 85,
        branches: 85,
        statements: 85,
      },
    },
  },
});
