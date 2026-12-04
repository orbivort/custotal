// Shared Vitest option blocks for the backend tier configs
// (vitest.config.ts / vitest.integration.config.ts / vitest.e2e.config.ts).
//
// Coverage is a root-only option: it is resolved from the ROOT config when the
// suite is started from the workspace root (`pnpm test:coverage`, and the
// `test:coverage` script that CI runs), and from a tier config only when that
// tier is run from apps/api with its own `--config`. Keeping the block here
// means the three tiers stay identical when they are run that way, and it is
// why the block is scoped to `src/` (project-root-relative) rather than the
// workspace-prefixed pattern the root config needs.
import type { CoverageOptions } from 'vitest/node';

export const backendCoverage: CoverageOptions = {
  include: ['src/**/*.ts'],
  // Vitest 5 ships no default coverage excludes, so the files that must never
  // count are named explicitly.
  exclude: [
    '**/*.d.ts',
    '**/*.{test,spec}.{ts,tsx}',
    // Prisma's generated client is emitted into the package source tree
    // (src/generated/prisma) so Node can resolve it as project code. It is a
    // disposable build artifact — git, ESLint, Prettier and Docker already
    // exclude it — and counting it would let generated code decide whether the
    // 85% floor is met (its files range from 0% to 100% depending on which
    // helpers a tier happens to touch).
    '**/src/generated/**',
  ],
  // `lcov` produces coverage/lcov.info, the format Codecov ingests in CI
  // (see .github/workflows/ci.yml).
  reporter: ['text', 'html', 'lcov'],
  // Fail the run when coverage drops below the agreed floor. Applied per tier
  // config, so the aggregated run (all three tiers) is what must clear 85%.
  thresholds: {
    lines: 85,
    functions: 85,
    branches: 85,
    statements: 85,
  },
};
