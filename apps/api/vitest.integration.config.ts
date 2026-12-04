// Backend INTEGRATION tests: supertest against the real Express app and a
// dedicated PostgreSQL database. The database is DERIVED (`<POSTGRES_DB>_test`,
// overridable with TEST_DATABASE_URL); migrations are applied in
// test/support/global-setup.ts. Each suite reseeds/resets so files stay
// independent. Files run sequentially — they share one database.
//
// Coverage is declared once in test/support/vitest-shared.ts and imported by
// every backend tier config — see that file for why it must be repeated.
import { defineConfig } from 'vitest/config';
// Importing the env module loads .env.test/.env from the workspace root
// (independent of cwd) before the values below are computed.
import { testDatabaseEnv } from './test/support/env.ts';
import { backendCoverage } from './test/support/vitest-shared.ts';

export default defineConfig({
  test: {
    name: 'api-integration',
    // `environment` is left at its default (`node`) — no DOM here.
    // Scope discovery explicitly: the only default excludes are node_modules
    // and .git, so an unscoped include can sweep up build output.
    include: ['test/integration/**/*.test.ts'],
    globalSetup: ['./test/support/global-setup.ts'],
    env: {
      NODE_ENV: 'test',
      // DATABASE_URL pinned to the resolved test database, and TEST_DATABASE_URL
      // pinned to the same value so workers do not resolve it twice.
      ...testDatabaseEnv(),
      COOKIE_SECURE: 'false',
    },
    // Tests share one database; run files sequentially to avoid cross-file interference.
    fileParallelism: false,
    hookTimeout: 60_000,
    testTimeout: 20_000,
    coverage: backendCoverage,
  },
});
