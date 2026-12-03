// Workspace-wide Vitest configuration.
//
// Root-only concerns live here (they are NOT allowed in project configs):
//   - `projects`: Vitest's monorepo mechanism (the former `workspace`
//     option was removed in v4). Each project under apps/ and packages/ is
//     discovered via its own vitest.config.ts, so `vitest run` at the root
//     executes every project's suite with per-project settings preserved.
//   - `coverage`: applied once for the whole process and reported across all
//     projects. `coverage.all` no longer exists, so `include` must be
//     explicit — it is what brings untested source files into the report.
//
// NOTE: the block below is the ONLY one that applies to a root invocation —
// including `--project <name>` runs. A package's own coverage block is used
// only when its script runs inside the package directory (e.g.
// `cd apps/web && vitest run --coverage`), which is why those blocks stay
// scoped to `src/`. The backend tiers import one shared block
// (test/support/vitest-shared.ts) so the three copies cannot drift apart.
//
// Run subsets with `--project api-unit` / `--project frontend` /
// `--project contracts` (glob and negation patterns are supported).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Match every package's Vitest config file(s). Packages may carry several
    // configs — backend splits unit / integration / e2e into one config per
    // tier because the tiers need mutually exclusive globalSetup / env /
    // parallelism settings — hence the `vitest*` pattern rather than a bare
    // directory glob. One file per tier also stays the supported shape because
    // each package script invokes its tier with an explicit `--config`, and
    // Vitest no longer searches parent directories for a config file.
    projects: ['apps/*/vitest*.config.ts', 'packages/*/vitest*.config.ts'],
    coverage: {
      // Vitest 5 matches coverage paths RELATIVE TO EACH PROJECT ROOT, so a
      // workspace-prefixed pattern (`apps/*/src/**`) matches nothing when
      // projects are selected with `--project` — the reporter then sees an
      // empty report and the thresholds pass vacuously. The leading `**/`
      // covers both shapes: `src/x.ts` in `--project` mode and
      // `apps/web/src/x.ts` in a whole-workspace run.
      include: ['**/src/**/*.{ts,tsx}'],
      // Vitest 5 no longer ships default coverage excludes
      // (`configDefaults.coverage.exclude` is an empty array), so everything
      // that must stay out of the report is spelled out here — including
      // node_modules, which `**/src/**` would otherwise reach in a
      // whole-workspace run.
      exclude: [
        '**/node_modules/**',
        '**/dist/**',
        '**/*.d.ts',
        '**/*.{test,spec}.{ts,tsx}',
        // Frontend test bootstrap, not application code.
        '**/src/test/**',
        '**/src/mocks/**',
        // Generated Prisma Client (apps/api/src/generated/prisma): a build
        // artifact, ignored by git/ESLint/Prettier/Docker. Counting it here
        // would make the whole-workspace floor depend on generated code.
        '**/src/generated/**',
      ],
      // `lcov` produces coverage/lcov.info, the format Codecov ingests in CI
      // (see .github/workflows/ci.yml); `text` is the console summary and
      // `html` the browsable local report. Listing `text`/`html` is what drops
      // the default `clover` and `json` reports.
      reporter: ['text', 'html', 'lcov'],
      // Whole-workspace floor, applied when running coverage across every
      // project (e.g. `pnpm test:coverage`) or a subset via `--project`.
      // A single tier run (`--project api-unit`) therefore cannot clear it —
      // the backend script runs all three tiers together, as before.
      thresholds: {
        lines: 85,
        functions: 85,
        branches: 85,
        statements: 85,
      },
    },
  },
});
