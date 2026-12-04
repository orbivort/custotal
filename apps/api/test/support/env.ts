// Shared test environment bootstrap for all backend Vitest projects (unit,
// integration, e2e) and the helper modules they import.
//
// Loads `.env.test` first, then `.env`, both from the WORKSPACE ROOT — NOT
// process.cwd(): when a suite is launched through the root vitest.config.ts
// `projects` glob the cwd is the workspace root, and when it is launched from
// apps/api it is the package. Resolving from this module's own location is the
// only form that works from both.
//
// Existing environment variables (e.g. TEST_DATABASE_URL exported by CI) always
// win over file values because loadEnvFile never overrides variables that are
// already set.
import { join, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { databaseNameOf, resolveTestDatabaseUrl } from '../../src/db-url.ts';

/** Absolute path of the API package, independent of process.cwd(). */
export const backendRoot = resolve(import.meta.dirname, '..', '..');

/** Absolute path of the workspace root, independent of process.cwd(). */
export const repoRoot = resolve(backendRoot, '..', '..');

for (const fileName of ['.env.test', '.env']) {
  try {
    loadEnvFile(join(repoRoot, fileName));
  } catch {
    // File missing or unreadable — fall back to the next candidate / exported env.
  }
}

/**
 * Dedicated test database connection string.
 *
 * Resolved by the SAME helper the application uses (`src/db-url.ts`), so a fresh
 * checkout needs no hand-written URL: `POSTGRES_*` already name the server, and
 * the database is that name with `_test` appended (`<POSTGRES_DB>_test`).
 * `TEST_DATABASE_URL` overrides it — that is how CI points at its own service
 * container, whose role and password differ from the development defaults.
 *
 * `DATABASE_URL` is never consulted here — it describes the application's
 * database, not the suite's. `testDatabaseEnv()` pins the computed value for
 * child processes, and `global-setup.ts` additionally asserts the name ends in
 * `_test` and is not the application database.
 */
export const testDatabaseUrl = resolveTestDatabaseUrl();

/** Name of the database the suites touch; the guards assert it ends in `_test`. */
export const testDatabaseName = databaseNameOf(testDatabaseUrl) ?? '';

/**
 * Environment for every child process and test worker that must reach the test
 * database: the Prisma CLI that applies migrations, the booted API server, and
 * the Vitest worker itself.
 *
 * Both variables are **pinned** to the value computed above, for two different
 * reasons:
 *
 * - `DATABASE_URL` is what the application (and `prisma.config.ts`) reads, so
 *   pinning it guarantees the process under test cannot inherit the development
 *   URL from the shell or from `.env`.
 * - `TEST_DATABASE_URL` makes this module idempotent. A worker re-imports it,
 *   and `resolveTestDatabaseUrl()` would otherwise append `_test` to whatever
 *   `POSTGRES_DB` it now sees, producing `custotal_test_test`.
 */
export function testDatabaseEnv(): Record<string, string> {
  return {
    DATABASE_URL: testDatabaseUrl,
    TEST_DATABASE_URL: testDatabaseUrl,
  };
}
