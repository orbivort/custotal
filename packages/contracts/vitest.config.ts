// Contracts unit tests: pure functions only, no environment needed (`node` is
// Vitest's default environment, so it is not restated).
//
// Discovered by the root `vitest.config.ts` projects glob
// (`packages/*/vitest*.config.ts`), so `pnpm test` at the root runs this project
// alongside the apps'. The coverage block below applies when this package's own
// scripts run it; a `--project contracts` run from the workspace root is
// reported through the root block instead (see that file for the pattern
// difference — coverage paths are matched relative to the project root).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'contracts',
    // Scoped explicitly: the only default excludes are node_modules and .git,
    // so an unscoped include would sweep up build output.
    include: ['src/**/*.test.ts'],
    coverage: {
      include: ['src/**/*.ts'],
      // Vitest 5 ships no default coverage excludes; `domain.ts` is
      // types-only and `*.d.ts`/test files must never count against the floor.
      exclude: ['**/*.d.ts', '**/*.{test,spec}.{ts,tsx}'],
      reporter: ['text', 'html', 'lcov'],
      thresholds: {
        lines: 85,
        functions: 85,
        branches: 85,
        statements: 85,
      },
    },
  },
});
