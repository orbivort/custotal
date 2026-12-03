// Apply Prisma migrations to the dedicated test database once, before any
// integration/e2e suite runs. Unit tests never enter here (their Vitest
// project has no globalSetup).
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { databaseNameOf, resolveDatabaseUrl } from '../../src/db-url.ts';
import { backendRoot, testDatabaseEnv, testDatabaseName } from './env.ts';

/**
 * Refuses to touch a database that is not obviously a test database.
 *
 * The suites this gates truncate their target between runs, so a connection
 * string pointing at the wrong database is a data-loss incident rather than a
 * failed test. Two invariants turn it back into a failed test:
 *
 * 1. the target name must end in `_test`;
 * 2. the target must not be the database the application itself resolves
 *    (`DATABASE_URL`, or `<POSTGRES_DB>` when that is unset) — this catches a
 *    project whose development database is itself named `..._test`.
 */
function assertTestDatabase(name: string): void {
  if (name === '') {
    throw new Error(
      'The test database could not be resolved. Set TEST_DATABASE_URL, or set POSTGRES_* so that ' +
        '"<POSTGRES_DB>_test" can be derived.',
    );
  }

  if (!name.endsWith('_test')) {
    throw new Error(
      `Refusing to run tests against database "${name}": the test database name must end in ` +
        '"_test" (the integration and e2e suites delete rows).',
    );
  }

  const appDatabase = databaseNameOf(resolveDatabaseUrl());
  if (appDatabase === name) {
    throw new Error(
      `Refusing to run tests against "${name}": it is also the database the application uses ` +
        '(DATABASE_URL / POSTGRES_DB). Point TEST_DATABASE_URL at a dedicated throwaway database.',
    );
  }
}

assertTestDatabase(testDatabaseName);

export default function globalSetup(): void {
  const prismaCli = join(backendRoot, 'node_modules', 'prisma', 'build', 'index.js');
  // The child is given the POSTGRES_* parts of the TEST database and an empty
  // DATABASE_URL, so `prisma.config.ts` derives the test database. A
  // DATABASE_URL inherited from the shell or from `.env` is therefore ignored.
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: backendRoot,
    env: { ...process.env, ...testDatabaseEnv() },
    stdio: 'pipe',
  });
}
